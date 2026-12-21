// Browser-side E2EE adapter for /e/<uuid>#v1... reviews.
import {
  parseLink,
  encodeLink,
  deriveRoomKeys,
  importPrivateKey,
  encryptEnvelope,
  decryptEnvelope,
  encryptPresence,
  decryptPresence,
} from "./crypto.js";

export const isEncrypted = location.pathname.startsWith("/e/");
const roomId = isEncrypted ? location.pathname.split("/")[2] : null;

let readyPromise;
let sessionInfo = null;
const localOnline = new Map();

async function init() {
  if (!isEncrypted) return null;
  if (!readyPromise) {
    readyPromise = (async () => {
      const parsed = parseLink(location.hash);
      const keys = await deriveRoomKeys(parsed.roomKey);
      const signerKey = parsed.skB64 ? await importPrivateKey(parsed.skB64) : null;
      sessionInfo = { ...parsed, roomId, ...keys, signerKey };
      return sessionInfo;
    })();
  }
  return readyPromise;
}

export async function e2eeInfo() {
  return init();
}

export function e2eeShareLink(asReader = false) {
  if (!sessionInfo) return location.origin + location.pathname;
  if (asReader) return encodeLink(location.origin, roomId, { role: "reader", roomKey: sessionInfo.roomKey });
  return location.origin + location.pathname + location.hash;
}

export function markOnline(id, name, online) {
  if (!id) return;
  if (online) localOnline.set(id, name);
  else localOnline.delete(id);
}

function deriveParticipants(events, latestRevision) {
  const people = new Map();
  const votes = new Map();
  for (const e of events) {
    if (e.participant && e.by) {
      people.set(e.participant, {
        id: e.participant,
        name: e.by,
        agent: e.role === "reviewer-agent",
        online: localOnline.has(e.participant),
        approved: false,
      });
    }
    if (e.revision === latestRevision && e.participant) {
      if (e.kind === "approve") votes.set(e.participant, true);
      if (e.kind === "withdraw") votes.set(e.participant, false);
    }
  }
  for (const [id, name] of localOnline.entries()) {
    if (!people.has(id)) {
      people.set(id, { id, name, agent: false, online: true, approved: false });
    } else {
      people.get(id).online = true;
    }
  }
  let count = 0;
  for (const p of people.values()) {
    p.approved = !!votes.get(p.id);
    if (p.approved) count++;
  }
  const list = [...people.values()];
  return {
    participants: list,
    approvals: { revision: latestRevision, count, total: list.length },
  };
}

async function rawFetch(endpoint, initOpts = {}) {
  const info = await init();
  const res = await fetch(location.pathname + "/" + endpoint, {
    ...initOpts,
    headers: {
      ...(initOpts.headers ?? {}),
      "X-Read-Token": info.readToken,
    },
  });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw Error(data.error || `Request failed (${res.status})`);
  return { data, info };
}

export async function e2eeApi(endpoint, body) {
  if (endpoint === "check") {
    const { data } = await rawFetch("check");
    return { cursor: data.cursor, rosterVersion: 0 };
  }

  if (endpoint.startsWith("view")) {
    const { data, info } = await rawFetch(endpoint);
    const snap = await decryptEnvelope(info.contentKey, data.snapshot);
    const events = [];
    for (const ev of data.events) {
      try {
        const plain = await decryptEnvelope(info.contentKey, ev);
        events.push({
          id: ev.cursor,
          at: ev.header.at,
          revision: ev.revision,
          ...plain,
        });
      } catch {
        events.push({
          id: ev.cursor,
          at: ev.header?.at ?? Date.now(),
          revision: ev.revision ?? data.version,
          kind: "comment",
          by: "Unknown",
          message: "[Unable to decrypt event]",
        });
      }
    }
    const { participants, approvals } = deriveParticipants(events, data.revision);
    return {
      title: snap.title,
      documents: snap.documents,
      revision: data.revision,
      version: data.version,
      cursor: data.cursor,
      more: data.more,
      closed: data.closed,
      expiresAt: data.expiresAt,
      events,
      participants,
      approvals,
      rosterVersion: 0,
      e2ee: true,
      role: info.role,
    };
  }

  if (endpoint === "feedback") {
    const info = await init();
    if (body.action === "join") {
      markOnline(body.clientId, body.name, true);
      return {
        person: { id: body.clientId, name: body.name },
        participants: [...localOnline.entries()].map(([id, name]) => ({
          id,
          name,
          agent: false,
          online: true,
          approved: false,
        })),
      };
    }
    if (info.role === "reader" || !info.signerKey) {
      throw Error("Read-only link · you can view this review, not edit or comment.");
    }
    const isVote = body.action === "approve" || body.action === "withdraw";
    const action = isVote ? "vote" : "comment";
    const payload = isVote
      ? { kind: body.action, by: body.name, participant: body.clientId }
      : {
          kind: body.kind,
          path: body.path,
          by: body.name,
          participant: body.clientId,
          ...(body.message !== undefined ? { message: body.message } : {}),
          ...(body.quote !== undefined ? { quote: body.quote } : {}),
          ...(body.pin !== undefined ? { pin: body.pin } : {}),
          ...(body.replyTo !== undefined ? { replyTo: body.replyTo } : {}),
          ...(body.payload !== undefined ? { payload: body.payload } : {}),
        };
    const envelope = await encryptEnvelope(
      info.contentKey,
      info.signerKey,
      info.role === "contributor" ? info.grant : null,
      { room: roomId, action, base: body.base },
      payload,
    );
    const { data } = await rawFetch("envelope", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ envelope }),
    });
    return data;
  }

  throw Error("Unsupported endpoint: " + endpoint);
}

export async function e2eePresence() {
  const info = await init();
  return {
    role: info.role,
    readToken: info.readToken,
    grantId: info.grant?.claims?.id ?? null,
    encrypt: (obj) => encryptPresence(info.presenceKey, obj),
    decrypt: (msg) => decryptPresence(info.presenceKey, msg),
  };
}
