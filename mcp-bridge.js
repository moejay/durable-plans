#!/usr/bin/env node
// Local zero-dependency stdio MCP bridge for end-to-end encrypted Durable Plans.
// Keeps encryption keys, signing keys, and ciphertext completely out of the LLM context.
import { createInterface } from "node:readline";
import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  b64u,
  genRoomKey,
  deriveRoomKeys,
  genIdentity,
  importPrivateKey,
  mintGrant,
  encryptEnvelope,
  decryptEnvelope,
  encodeLink,
  parseLink,
} from "./crypto.js";

const ORIGIN = (process.env.DURABLE_PLANS_ORIGIN || "http://127.0.0.1:8787").replace(/\/+$/, "");
const STORE_DIR = process.env.DURABLE_PLANS_HOME || join(homedir(), ".config", "durable-plans");
const ROOMS_DIR = join(STORE_DIR, "rooms");
const INFO = { name: "durable-plans-mcp", version: "0.2.0" };

function ensureStore() {
  mkdirSync(ROOMS_DIR, { recursive: true, mode: 0o700 });
}

function getApiKey() {
  if (process.env.DURABLE_PLANS_KEY) return process.env.DURABLE_PLANS_KEY.trim();
  const p = join(STORE_DIR, "service.json");
  if (existsSync(p)) {
    const data = JSON.parse(readFileSync(p, "utf8"));
    if (data.key) return data.key;
  }
  throw Error("No Durable Plans API key configured. Set DURABLE_PLANS_KEY or save service.json.");
}

function saveRoom(record) {
  ensureStore();
  writeFileSync(join(ROOMS_DIR, record.room + ".json"), JSON.stringify(record, null, 2), { mode: 0o600 });
}

function loadRoom(id) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw Error("Invalid room ID");
  const p = join(ROOMS_DIR, id + ".json");
  if (!existsSync(p)) throw Error("No local author key found for this room");
  return JSON.parse(readFileSync(p, "utf8"));
}

function deleteLocalRoom(id) {
  const p = join(ROOMS_DIR, id + ".json");
  if (existsSync(p)) unlinkSync(p);
}

async function apiFetch(path, { method = "GET", body, readToken, useApiKey = false } = {}) {
  const headers = {};
  if (readToken) headers["X-Read-Token"] = readToken;
  if (useApiKey) headers["Authorization"] = "Bearer " + getApiKey();
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(ORIGIN + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(32_000),
  });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw Error(data.error || `Request failed (${res.status})`);
  return data;
}

function validateDocs(input, previous = []) {
  if (!Array.isArray(input) || !input.length || input.length > 16) throw Error("Provide 1–16 documents");
  const map = new Map(previous.map((d) => [d.path, d]));
  const seen = new Set();
  for (const d of input) {
    if (!d || typeof d.path !== "string" || !d.path.trim() || d.path.length > 128) throw Error("Invalid document path");
    const path = d.path.trim();
    if (seen.has(path)) throw Error("Duplicate document path: " + path);
    seen.add(path);
    if (d.url !== undefined) {
      if (d.content !== undefined) throw Error("Provide url or content, not both");
      map.set(path, { path, url: d.url });
    } else if (typeof d.content === "string") {
      map.set(path, { path, content: d.content });
    } else {
      throw Error("Document needs content or url");
    }
  }
  return [...map.values()];
}

function deriveParticipants(events, revision) {
  const people = new Map();
  const votes = new Map();
  for (const e of events) {
    if (e.participant && e.by) {
      people.set(e.participant, { id: e.participant, name: e.by, agent: e.role === "reviewer-agent", approved: false });
    }
    if (e.revision === revision && e.participant) {
      if (e.kind === "approve") votes.set(e.participant, true);
      if (e.kind === "withdraw") votes.set(e.participant, false);
    }
  }
  let count = 0;
  for (const p of people.values()) {
    p.approved = !!votes.get(p.id);
    if (p.approved) count++;
  }
  const list = [...people.values()];
  return { participants: list, approvals: { revision, count, total: list.length } };
}

async function decryptView(contentKey, raw) {
  const snap = raw.snapshot ? await decryptEnvelope(contentKey, raw.snapshot) : null;
  const events = [];
  for (const ev of raw.events ?? []) {
    const plain = await decryptEnvelope(contentKey, ev);
    events.push({ id: ev.cursor, at: ev.header.at, revision: ev.revision, ...plain });
  }
  return {
    id: raw.room,
    title: snap?.title,
    revision: raw.revision,
    version: raw.version,
    cursor: raw.cursor,
    more: raw.more,
    closed: raw.closed,
    expiresAt: raw.expiresAt,
    documents: snap?.documents,
    events,
    revoked: raw.revoked,
    ...deriveParticipants(events, raw.revision),
  };
}

// Modular room subscription stream — ready for future live author Q&A wake-ups.
export class RoomStream {
  constructor(roomId, roomKey) {
    this.roomId = roomId;
    this.roomKey = roomKey;
    this.ws = null;
  }
  async connect(onChange) {
    const { readToken } = await deriveRoomKeys(this.roomKey);
    const wsUrl = ORIGIN.replace(/^http/, "ws") + `/e/${this.roomId}/live`;
    this.ws = new WebSocket(wsUrl);
    this.ws.addEventListener("open", () => this.ws.send(JSON.stringify({ type: "auth", rt: readToken })));
    this.ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "changed") onChange(m.cursor);
    });
  }
  close() {
    this.ws?.close();
  }
}

const str = { type: "string" };
const int = { type: "integer", minimum: 0 };
const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const docsSchema = {
  type: "array",
  items: obj({ path: str, content: str, url: str }, ["path"]),
};

const TOOLS = [
  {
    name: "session_create",
    description: "Create an end-to-end encrypted review. Keys stay local; returns shareable contributor and reader links.",
    inputSchema: obj({ title: str, documents: docsSchema }, ["title", "documents"]),
  },
  {
    name: "session_read",
    description: "Read and locally decrypt an authored review.",
    inputSchema: obj({ id: str, after: int, version: int }, ["id"]),
  },
  {
    name: "session_wait",
    description: "Wait up to 25s for new encrypted events after cursor, decrypted locally.",
    inputSchema: obj({ id: str, after: int, seconds: { ...int, maximum: 25 } }, ["id", "after"]),
  },
  {
    name: "session_respond",
    description: "Reply to feedback or publish a new encrypted revision (include base + documents).",
    inputSchema: obj({ id: str, message: str, replyTo: int, base: int, documents: docsSchema }, ["id", "message"]),
  },
  {
    name: "session_share",
    description: "Mint a fresh role-encoded link ('contributor' or 'reader') for an authored review.",
    inputSchema: obj({ id: str, role: { type: "string", enum: ["contributor", "reader"] }, label: str }, ["id", "role"]),
  },
  {
    name: "session_revoke",
    description: "Revoke a specific contributor grant ID so it can no longer write to the review.",
    inputSchema: obj({ id: str, grantId: str }, ["id", "grantId"]),
  },
  {
    name: "session_close",
    description: "Close an authored review (read-only; auto-deletes after 7 days).",
    inputSchema: obj({ id: str, message: str }, ["id"]),
  },
  {
    name: "session_delete",
    description: "Immediately and permanently delete an authored review from the server and local keystore.",
    inputSchema: obj({ id: str }, ["id"]),
  },
  {
    name: "review_read",
    description: "As a reviewer, decrypt and read a shared encrypted review link (#v1...).",
    inputSchema: obj({ review: str, version: int, after: int }, ["review"]),
  },
  {
    name: "review_wait",
    description: "As a reviewer, wait up to 25s for new encrypted events on a shared review link.",
    inputSchema: obj({ review: str, after: int, seconds: { ...int, maximum: 25 } }, ["review", "after"]),
  },
  {
    name: "review_comment",
    description: "As a contributor reviewer, encrypt and sign a comment, question, edit, reply, or questionnaire response.",
    inputSchema: obj(
      {
        review: str,
        name: str,
        clientId: str,
        base: int,
        path: str,
        kind: { type: "string", enum: ["comment", "question", "edit", "reply", "response"] },
        message: str,
        quote: str,
        pin: { type: "object" },
        replyTo: int,
        payload: { type: ["object", "array"] },
      },
      ["review", "name", "base", "path"],
    ),
  },
  {
    name: "review_participate",
    description: "As a contributor reviewer, approve or withdraw approval on the latest revision.",
    inputSchema: obj(
      {
        review: str,
        name: str,
        clientId: str,
        base: int,
        action: { type: "string", enum: ["approve", "withdraw"] },
      },
      ["review", "name", "base", "action"],
    ),
  },
];

async function runTool(name, a) {
  if (name === "session_create") {
    const room = crypto.randomUUID();
    const roomKeyBytes = genRoomKey();
    const roomKey = b64u(roomKeyBytes);
    const { contentKey, readTokenHash } = await deriveRoomKeys(roomKeyBytes);
    const author = await genIdentity();
    const docs = validateDocs(a.documents);
    const envelope = await encryptEnvelope(
      contentKey,
      author.privateKey,
      null,
      { room, action: "revise", base: 0 },
      { kind: "created", by: "Agent", title: a.title.trim().slice(0, 100), documents: docs },
    );
    const created = await apiFetch(`/e/${room}/create`, {
      method: "POST",
      useApiKey: true,
      body: { pkAuthor: author.pkB64, readTokenHash, envelope },
    });
    const contrib = await genIdentity();
    const grant = await mintGrant(author.privateKey, { room, role: "contributor", pk: contrib.pkB64 });
    saveRoom({
      room,
      roomKey,
      pkAuthor: author.pkB64,
      skAuthor: author.skB64,
      grants: [{ id: grant.claims.id, role: "contributor", label: "default", createdAt: Date.now() }],
    });
    return {
      id: room,
      revision: created.revision,
      cursor: created.cursor,
      expiresAt: created.expiresAt,
      contributorUrl: encodeLink(ORIGIN, room, { role: "contributor", roomKey, skB64: contrib.skB64, grant }),
      readerUrl: encodeLink(ORIGIN, room, { role: "reader", roomKey }),
      contributorGrantId: grant.claims.id,
    };
  }

  if (name === "session_share") {
    const rec = loadRoom(a.id);
    if (a.role === "reader") {
      return { role: "reader", url: encodeLink(ORIGIN, rec.room, { role: "reader", roomKey: rec.roomKey }) };
    }
    const authorKey = await importPrivateKey(rec.skAuthor);
    const contrib = await genIdentity();
    const grant = await mintGrant(authorKey, { room: rec.room, role: "contributor", pk: contrib.pkB64 });
    rec.grants.push({ id: grant.claims.id, role: "contributor", label: a.label || "shared", createdAt: Date.now() });
    saveRoom(rec);
    return {
      role: "contributor",
      grantId: grant.claims.id,
      url: encodeLink(ORIGIN, rec.room, { role: "contributor", roomKey: rec.roomKey, skB64: contrib.skB64, grant }),
    };
  }

  if (name === "session_revoke") {
    const rec = loadRoom(a.id);
    const { contentKey, readToken } = await deriveRoomKeys(rec.roomKey);
    const authorKey = await importPrivateKey(rec.skAuthor);
    const envelope = await encryptEnvelope(
      contentKey,
      authorKey,
      null,
      { room: rec.room, action: "revoke", targetGrantId: a.grantId },
      { kind: "revoked", by: "Agent", message: "Access link revoked." },
    );
    return apiFetch(`/e/${rec.room}/envelope`, { method: "POST", readToken, useApiKey: true, body: { envelope } });
  }

  if (name === "session_read" || name === "session_wait") {
    const rec = loadRoom(a.id);
    const { contentKey, readToken } = await deriveRoomKeys(rec.roomKey);
    const q = new URLSearchParams();
    if (a.after != null) q.set("after", String(a.after));
    if (a.version != null) q.set("version", String(a.version));
    if (a.seconds != null) q.set("seconds", String(a.seconds));
    const ep = name === "session_wait" ? "wait" : "view";
    const raw = await apiFetch(`/e/${rec.room}/${ep}${q.size ? "?" + q : ""}`, { readToken, useApiKey: true });
    return decryptView(contentKey, raw);
  }

  if (name === "session_respond") {
    const rec = loadRoom(a.id);
    const { contentKey, readToken } = await deriveRoomKeys(rec.roomKey);
    const authorKey = await importPrivateKey(rec.skAuthor);
    const curRaw = await apiFetch(`/e/${rec.room}/view`, { readToken, useApiKey: true });
    const cur = await decryptView(contentKey, curRaw);
    const isRevise = Array.isArray(a.documents);
    const action = isRevise ? "revise" : "comment";
    const payload = isRevise
      ? {
          kind: "revision",
          by: "Agent",
          message: a.message,
          replyTo: a.replyTo,
          title: cur.title,
          paths: a.documents.map((d) => d.path),
          documents: validateDocs(a.documents, cur.documents),
        }
      : { kind: "reply", by: "Agent", message: a.message, replyTo: a.replyTo };
    const envelope = await encryptEnvelope(
      contentKey,
      authorKey,
      null,
      { room: rec.room, action, base: a.base ?? cur.revision },
      payload,
    );
    return apiFetch(`/e/${rec.room}/envelope`, { method: "POST", readToken, useApiKey: true, body: { envelope } });
  }

  if (name === "session_close") {
    const rec = loadRoom(a.id);
    const { contentKey, readToken } = await deriveRoomKeys(rec.roomKey);
    const authorKey = await importPrivateKey(rec.skAuthor);
    const envelope = await encryptEnvelope(
      contentKey,
      authorKey,
      null,
      { room: rec.room, action: "close" },
      { kind: "closed", by: "Agent", message: a.message || "Review closed." },
    );
    return apiFetch(`/e/${rec.room}/envelope`, { method: "POST", readToken, useApiKey: true, body: { envelope } });
  }

  if (name === "session_delete") {
    const rec = loadRoom(a.id);
    const { contentKey, readToken } = await deriveRoomKeys(rec.roomKey);
    const authorKey = await importPrivateKey(rec.skAuthor);
    const envelope = await encryptEnvelope(
      contentKey,
      authorKey,
      null,
      { room: rec.room, action: "delete" },
      { kind: "deleted", by: "Agent" },
    );
    const res = await apiFetch(`/e/${rec.room}/envelope`, {
      method: "POST",
      readToken,
      useApiKey: true,
      body: { envelope },
    });
    deleteLocalRoom(rec.room);
    return res;
  }

  if (name === "review_read" || name === "review_wait") {
    const parsed = parseLink(a.review);
    const { contentKey, readToken } = await deriveRoomKeys(parsed.roomKey);
    const q = new URLSearchParams();
    if (a.after != null) q.set("after", String(a.after));
    if (a.version != null) q.set("version", String(a.version));
    if (a.seconds != null) q.set("seconds", String(a.seconds));
    const ep = name === "review_wait" ? "wait" : "view";
    const raw = await apiFetch(`/e/${parsed.roomId}/${ep}${q.size ? "?" + q : ""}`, { readToken });
    const view = await decryptView(contentKey, raw);
    return { ...view, role: parsed.role };
  }

  if (name === "review_comment" || name === "review_participate") {
    const parsed = parseLink(a.review);
    if (parsed.role === "reader" || !parsed.skB64) {
      throw Error("Read-only review link cannot post comments or approvals");
    }
    const { contentKey, readToken } = await deriveRoomKeys(parsed.roomKey);
    const signerKey = await importPrivateKey(parsed.skB64);
    const participant = a.clientId || "agent-" + a.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const isVote = name === "review_participate";
    const payload = isVote
      ? { kind: a.action, by: a.name, participant, role: "reviewer-agent" }
      : {
          kind: a.kind || (a.replyTo ? "reply" : "comment"),
          path: a.path,
          by: a.name,
          participant,
          role: "reviewer-agent",
          ...(a.message !== undefined ? { message: a.message } : {}),
          ...(a.quote !== undefined ? { quote: a.quote } : {}),
          ...(a.pin !== undefined ? { pin: a.pin } : {}),
          ...(a.replyTo !== undefined ? { replyTo: a.replyTo } : {}),
          ...(a.payload !== undefined ? { payload: a.payload } : {}),
        };
    const envelope = await encryptEnvelope(
      contentKey,
      signerKey,
      parsed.role === "contributor" ? parsed.grant : null,
      { room: parsed.roomId, action: isVote ? "vote" : "comment", base: a.base },
      payload,
    );
    return apiFetch(`/e/${parsed.roomId}/envelope`, { method: "POST", readToken, body: { envelope } });
  }

  throw Error("Unknown tool: " + name);
}

async function handleRpc(req) {
  const { id, method, params: p = {} } = req;
  if (id === undefined || id === null) return null;
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (method === "initialize") {
    return reply({
      protocolVersion: p.protocolVersion || "2025-11-25",
      serverInfo: INFO,
      capabilities: { tools: {} },
    });
  }
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: TOOLS });
  if (method === "tools/call") {
    try {
      const out = await runTool(p.name, p.arguments ?? {});
      return reply({ content: [{ type: "text", text: JSON.stringify(out) }], isError: false });
    } catch (e) {
      return reply({ content: [{ type: "text", text: e.message }], isError: true });
    }
  }
  return err(-32601, "Method not found");
}

// Run stdio loop when executed directly.
if (import.meta.url === "file://" + process.argv[1]) {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed);
      const res = await handleRpc(req);
      if (res) process.stdout.write(JSON.stringify(res) + "\n");
    } catch (e) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: e.message } }) + "\n");
    }
  });
}
