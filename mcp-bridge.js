#!/usr/bin/env node
// Local zero-dependency stdio MCP bridge for end-to-end encrypted Durable Pair.
// Author signing keys stay local. Full encrypted review links contain read keys.
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { UserError, message, setup, origin, getApiKey, saveRoom, loadRoom, deleteLocalRoom, saveLink, loadLink } from "./store.js";
import {
  b64u,
  genRoomKey,
  deriveRoomKeys,
  genIdentity,
  importPrivateKey,
  mintGrant,
  encryptEnvelope,
  openView,
  encodeLink,
} from "./crypto.js";

const INFO = { name: "durable-plans-mcp", version: "0.2.0" };

async function apiFetch(path, { method = "GET", body, readToken, useApiKey = false } = {}) {
  const headers = {};
  if (readToken) headers["X-Read-Token"] = readToken;
  if (useApiKey) headers["Authorization"] = "Bearer " + getApiKey();
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(origin() + path, {
    redirect: "error",
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(32_000),
  });
  if (!res.ok) {
    const hints = {
      401: "Check your service key with durable-plans-mcp login.",
      403: "Access denied. Check the key or grant.",
      404: "Review not found or expired.",
      409: "Revision conflict. Read the latest revision first.",
      429: "Quota exceeded. Try again later.",
    };
    const detail = await res.json().catch(() => null);
    const hint = /revoked/i.test(detail?.error) ? "Access revoked." : hints[res.status] || "Request failed.";
    throw new UserError(`HTTP ${res.status}: ${hint}`);
  }
  const data = await res.json();
  if (!path.endsWith("/envelope")) return data;
  // Never forward a raw transport response to MCP.
  const { cursor, revision, closed, expiresAt, deleted, revoked } = data;
  return { cursor, revision, closed, expiresAt, deleted, revoked };
}

function validateDocs(input, previous = []) {
  if (!Array.isArray(input) || !input.length || input.length > 16) throw new UserError("Provide 1–16 documents");
  const map = new Map(previous.map((d) => [d.path, d]));
  const seen = new Set();
  for (const d of input) {
    if (!d || typeof d.path !== "string" || !d.path.trim() || d.path.length > 128) throw new UserError("Invalid document path");
    const path = d.path.trim();
    if (seen.has(path)) throw new UserError("Duplicate document path");
    seen.add(path);
    if (d.url !== undefined) {
      if (d.content !== undefined) throw new UserError("Provide url or content, not both");
      map.set(path, { path, url: d.url });
    } else if (typeof d.content === "string") {
      map.set(path, { path, content: d.content });
    } else {
      throw new UserError("Document needs content or url");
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

async function decryptView(contentKey, raw, room, options) {
  const { snap, events } = await openView(contentKey, raw, room, options);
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
    const wsUrl = origin().replace(/^http/, "ws") + `/e/${this.roomId}/live`;
    this.ws = new WebSocket(wsUrl);
    this.ws.addEventListener("open", () => this.ws.send(JSON.stringify({ type: "auth", rt: readToken })));
    this.ws.addEventListener("message", (e) => {
      let m;
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m?.type === "changed" && Number.isSafeInteger(m.cursor)) onChange(m.cursor);
    });
  }
  close() {
    this.ws?.close();
  }
}

const storeLink = (room, options) => saveLink(encodeLink(origin(), room, options));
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
    description: "Create an end-to-end encrypted review. Keys stay local; returns local contributor and reader IDs, never links.",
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
    description: "Save a private link locally and return its review ID ('contributor' or 'reader') for an authored review.",
    inputSchema: obj({ id: str, role: { type: "string", enum: ["contributor", "reader"] }, label: str }, ["id", "role"]),
  },
  {
    name: "session_revoke",
    description: "Revoke a specific contributor grant ID so it can no longer write to the review.",
    inputSchema: obj({ id: str, grantId: str }, ["id", "grantId"]),
  },
  {
    name: "session_close",
    description: "Close an authored review and make it read-only. The returned expiresAt is the earlier of the existing deadline and the tier cap.",
    inputSchema: obj({ id: str, message: str }, ["id"]),
  },
  {
    name: "session_delete",
    description: "Immediately and permanently delete an authored review from the server and local keystore.",
    inputSchema: obj({ id: str }, ["id"]),
  },
  {
    name: "review_read",
    description: "As a reviewer, decrypt and read a locally imported review by ID.",
    inputSchema: obj({ review: str, version: int, after: int }, ["review"]),
  },
  {
    name: "review_wait",
    description: "As a reviewer, wait up to 25s for new encrypted events using a local review ID.",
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
    if (typeof a.title !== "string" || !a.title.trim()) throw new UserError("Provide a review title.");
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
      contributorReview: storeLink(room, { role: "contributor", roomKey, skB64: contrib.skB64, grant }),
      readerReview: storeLink(room, { role: "reader", roomKey }),
      contributorGrantId: grant.claims.id,
    };
  }

  if (name === "session_share") {
    if (!["reader", "contributor"].includes(a.role)) throw new UserError("Choose reader or contributor.");
    const rec = loadRoom(a.id);
    if (a.role === "reader") {
      return { role: "reader", review: storeLink(rec.room, { role: "reader", roomKey: rec.roomKey }) };
    }
    const authorKey = await importPrivateKey(rec.skAuthor);
    const contrib = await genIdentity();
    const grant = await mintGrant(authorKey, { room: rec.room, role: "contributor", pk: contrib.pkB64 });
    rec.grants.push({ id: grant.claims.id, role: "contributor", label: a.label || "shared", createdAt: Date.now() });
    saveRoom(rec);
    return {
      role: "contributor",
      grantId: grant.claims.id,
      review: storeLink(rec.room, { role: "contributor", roomKey: rec.roomKey, skB64: contrib.skB64, grant }),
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
    return decryptView(contentKey, raw, rec.room, { pkAuthor: rec.pkAuthor, version: a.version, wait: ep === "wait" });
  }

  if (name === "session_respond") {
    const rec = loadRoom(a.id);
    const { contentKey, readToken } = await deriveRoomKeys(rec.roomKey);
    const authorKey = await importPrivateKey(rec.skAuthor);
    const curRaw = await apiFetch(`/e/${rec.room}/view`, { readToken, useApiKey: true });
    const cur = await decryptView(contentKey, curRaw, rec.room, { pkAuthor: rec.pkAuthor });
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
    const parsed = loadLink(a.review);
    const { contentKey, readToken } = await deriveRoomKeys(parsed.roomKey);
    const q = new URLSearchParams();
    if (a.after != null) q.set("after", String(a.after));
    if (a.version != null) q.set("version", String(a.version));
    if (a.seconds != null) q.set("seconds", String(a.seconds));
    const ep = name === "review_wait" ? "wait" : "view";
    const raw = await apiFetch(`/e/${parsed.roomId}/${ep}${q.size ? "?" + q : ""}`, { readToken });
    const view = await decryptView(contentKey, raw, parsed.roomId, { link: parsed, version: a.version, wait: ep === "wait" });
    return { ...view, role: parsed.role };
  }

  if (name === "review_comment" || name === "review_participate") {
    const parsed = loadLink(a.review);
    if (parsed.role === "reader" || !parsed.skB64) {
      throw new UserError("Read-only review link cannot post comments or approvals");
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

  throw new UserError("Unknown tool");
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
      return reply({ content: [{ type: "text", text: message(e) }], isError: true });
    }
  }
  return err(-32601, "Method not found");
}

// Run stdio loop when executed directly.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [, , command, ...extra] = process.argv;
  const usage = "Usage: durable-plans-mcp [--approved-origin ORIGIN | login | import | --help]\nNo arguments: MCP stdio. login/import: redirect a private key/link file on stdin.";
  try {
    if (command === undefined || command === "--approved-origin") {
      if (command && extra.length !== 1) throw new UserError(usage);
      // The approval must come from the trusted launcher, not the injected environment.
      if (command || process.env.DURABLE_PLANS_KEY?.trim()) {
        if (origin() !== extra[0])
          throw new UserError("Origin not approved. Pin the trusted service with --approved-origin and check DURABLE_PLANS_ORIGIN.");
      }
      startStdio();
    } else if (extra.length) throw new UserError(usage);
    else if (command === "--help" || command === "-h") console.log(usage);
    else if (command === "login" || command === "import") setup(command);
    else throw new UserError(usage);
  } catch (e) {
    console.error(message(e));
    process.exitCode = 1;
  }
}

function startStdio() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const req = JSON.parse(trimmed);
      const res = await handleRpc(req);
      if (res) process.stdout.write(JSON.stringify(res) + "\n");
    } catch (e) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON-RPC request" } }) + "\n");
    }
  });
}
