// Zero-knowledge EncryptedRoom DO + CloudControl DO (keys, quotas, pauses, abuse reports).
import { DurableObject } from "cloudflare:workers";
import { sha256B64, verifyEnvelope, b64u } from "./crypto.js";

const DAY_MS = 86_400_000;
const TIERS = {
  anonymous: { roomsPerDay: 3, snapshotBytes: 256 * 1024, ttlDays: 7, closedDays: 2, fetches: 1000 },
  github: { roomsPerDay: 20, snapshotBytes: 2 * 1024 * 1024, ttlDays: 30, closedDays: 7 },
};
const digest = (s) => typeof s === "string" && /^[\w-]{43}$/.test(s);
const failure = (e) => e instanceof HttpError
  ? { status: e.status, body: { error: e.message } }
  : { status: 400, body: { error: "Invalid request" } };

// Keep each SQLite KV value below the row limit, and share revisions with the event log.
function storeRevision(kv, meta, envelope) {
  const text = JSON.stringify(envelope);
  const prefix = `rev:${meta.revision}:`;
  let parts = 0;
  for (let i = 0; i < text.length; i += 512 * 1024) {
    kv.put(prefix + parts++, text.slice(i, i + 512 * 1024));
  }
  kv.put(prefix + "count", parts);
  kv.put("ev:" + meta.cursor, { cursor: meta.cursor, revision: meta.revision });
}

function revision(kv, version) {
  const prefix = `rev:${version}:`;
  const count = kv.get(prefix + "count");
  let text = "";
  for (let i = 0; i < count; i++) text += kv.get(prefix + i);
  return JSON.parse(text);
}

// Reject unrecognized cleartext fields rather than persisting arbitrary client JSON.
function validateWire(env) {
  const only = (obj, fields) => obj && Object.keys(obj).every(k => fields.includes(k));
  const id = s => typeof s === "string" && /^[\w-]{8,128}$/.test(s);
  const h = env?.header;
  const g = env?.grant;
  ok(only(env, ["header", "ciphertext", "sig", "grant"]) &&
    only(h, ["room", "epoch", "action", "base", "grantId", "targetGrantId", "msgId", "iv", "at"]) &&
    id(h.msgId) && (h.grantId === "author" || id(h.grantId)) &&
    (h.targetGrantId === undefined || id(h.targetGrantId)) &&
    h.epoch === 1 && [h.base, h.at].every(Number.isSafeInteger) &&
    typeof h.iv === "string" && /^[\w-]{16}$/.test(h.iv) &&
    typeof env.ciphertext === "string" && /^[\w-]{22,}$/.test(env.ciphertext) &&
    (g === undefined || (only(g, ["claims", "sig"]) && only(g.claims, ["room", "id", "pk", "epoch", "role"]) &&
      digest(g.claims.pk) && g.claims.epoch === 1 && g.claims.role === "contributor")),
    400, "Invalid encrypted envelope");
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const ok = (cond, status, msg) => {
  if (!cond) throw new HttpError(status, msg);
};

export class EncryptedRoom extends DurableObject {
  peers = new Map();
  listeners = new Set();

  broadcast(data, except) {
    const json = JSON.stringify(data);
    for (const ws of this.peers.keys()) {
      if (ws !== except && this.peers.get(ws).authed) {
        try {
          ws.send(json);
        } catch {
          this.peers.delete(ws);
        }
      }
    }
  }

  closeAll(code = 1000, reason = "Closed", onlyGrantId = null) {
    for (const [ws, info] of this.peers.entries()) {
      if (onlyGrantId && info.grantId !== onlyGrantId) continue;
      try {
        ws.close(code, reason);
      } catch {}
      this.peers.delete(ws);
    }
  }

  wake() {
    for (const done of this.listeners) done();
  }

  async authorize(owner) {
    ok(owner && Object.hasOwn(TIERS, owner.tier), 403, "Verified owner required");
    const control = (this.env.CONTROL ?? this.ctx.exports.CloudControl).getByName("global");
    const result = await control.run("access", owner);
    if (result.status !== 200) {
      this.closeAll(4003, "Access denied");
      throw new HttpError(result.status, "Access denied");
    }
  }

  current(previous) {
    const meta = this.ctx.storage.kv.get("meta");
    ok(meta && meta.instance === previous.instance && Date.now() < meta.expiresAt, 410, "Review expired");
    ok(!meta.paused, 503, "Review paused");
    return meta;
  }

  countFetch(meta) {
    const limit = TIERS[meta.owner.tier].fetches;
    if (!limit) return;
    const kv = this.ctx.storage.kv;
    const count = kv.get("fetches") ?? 0;
    ok(count < limit, 429, "Room fetch limit reached");
    kv.put("fetches", count + 1);
  }

  async alarm() {
    const kv = this.ctx.storage.kv;
    const meta = kv.get("meta");
    if (!meta) return;
    if (Date.now() >= meta.expiresAt) {
      this.closeAll(1000, "Expired");
      this.wake();
      await this.ctx.storage.deleteAll();
      kv.put("expired", true);
    } else {
      await this.ctx.storage.setAlarm(meta.expiresAt);
    }
  }

  async ensureAlive(meta) {
    if (!meta) throw new HttpError(this.ctx.storage.kv.get("expired") ? 410 : 404, "Unknown review");
    if (Date.now() >= meta.expiresAt) {
      await this.alarm();
      throw new HttpError(410, "This review has expired and been deleted.");
    }
    ok(!meta.paused, 503, "This review is temporarily paused.");
  }

  async checkReadToken(meta, token) {
    ok(typeof token === "string" && token.length >= 16, 403, "Missing read token");
    const hash = await sha256B64(token);
    ok(hash === meta.readTokenHash, 403, "Invalid read token");
  }

  async fetch(req) {
    const meta = this.ctx.storage.kv.get("meta");
    if (!meta || meta.closed || meta.paused || Date.now() >= meta.expiresAt || this.peers.size >= 32) {
      return new Response(null, { status: 403 });
    }
    try {
      await this.authorize(meta.owner);
      if (this.current(meta).closed || this.peers.size >= 32) throw Error();
    } catch {
      return new Response(null, { status: 403 });
    }
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const peer = { id: crypto.randomUUID(), authed: false, grantId: null };
    this.peers.set(ws, peer);
    const leave = () => {
      if (this.peers.delete(ws) && peer.authed) {
        this.authorize(meta.owner).then(() => this.broadcast({ type: "leave", id: peer.id })).catch(() => {});
      }
    };
    ws.addEventListener("close", leave);
    ws.addEventListener("error", leave);
    let last = 0;
    ws.addEventListener("message", async ({ data }) => {
      try {
        if (typeof data !== "string" || data.length > 4096) throw Error();
        const msg = JSON.parse(data);
        await this.authorize(meta.owner);
        if (!this.peers.has(ws) || this.current(meta).closed) throw Error();
        if (!peer.authed) {
          if (msg.type !== "auth" || typeof msg.rt !== "string") throw Error();
          const cur = this.ctx.storage.kv.get("meta");
          if (!cur || cur.paused || Date.now() >= cur.expiresAt) throw Error();
          if ((await sha256B64(msg.rt)) !== cur.readTokenHash) throw Error();
          const revoked = new Set(this.ctx.storage.kv.get("revoked") ?? []);
          if (msg.grantId && revoked.has(msg.grantId)) throw Error();
          this.countFetch(this.current(meta));
          peer.authed = true;
          peer.grantId = msg.grantId ?? null;
          ws.send(JSON.stringify({ type: "ready", id: peer.id, cursor: cur.cursor }));
          return;
        }
        // Relay opaque encrypted presence payloads only; server never sees names or coords.
        if (msg.type === "enc" && typeof msg.iv === "string" && typeof msg.ct === "string" && Date.now() - last >= 25) {
          last = Date.now();
          this.broadcast({ type: "enc", id: peer.id, iv: msg.iv, ct: msg.ct }, ws);
        }
      } catch {
        ws.close(1008, "Invalid frame");
        leave();
      }
    });
    return new Response(null, { status: 101, webSocket: client });
  }

  async run(op, args = {}) {
    try {
      return { status: 200, body: await this.action(op, args) };
    } catch (e) {
      return failure(e);
    }
  }

  async action(op, a) {
    const kv = this.ctx.storage.kv;
    let m = kv.get("meta");

    if (op === "admin") {
      ok(m, 404, "Unknown review");
      if (a.action === "delete") {
        this.closeAll(1000, "Removed");
        this.wake();
        await this.ctx.storage.deleteAll();
        return { deleted: true };
      }
      m.paused = a.action === "pause";
      kv.put("meta", m);
      if (m.paused) {
        this.closeAll(4003, "Paused");
        this.wake();
      }
      return { room: m.room, paused: m.paused };
    }

    if (op === "create") {
      ok(!m && !kv.get("expired"), 409, "Room already exists");
      ok(typeof a.room === "string" && /^[0-9a-f-]{36}$/.test(a.room), 400, "Invalid room ID");
      ok(digest(a.pkAuthor), 400, "Invalid author public key");
      ok(digest(a.readTokenHash), 400, "Invalid read token hash");
      const env = a.envelope;
      const bytes = new TextEncoder().encode(JSON.stringify(env ?? {})).length;
      const limits = TIERS[a.owner.tier];
      ok(bytes <= limits.snapshotBytes, 413, "Encrypted snapshot too large");
      validateWire(env);
      ok(env.header.base === 0, 400, "Initial revision must have base zero");
      const { role } = await verifyEnvelope(a.pkAuthor, env, a.room);
      ok(role === "author" && env.header.action === "revise", 403, "Creation requires author revision envelope");
      await this.authorize(a.owner);
      ok(!kv.get("meta") && !kv.get("expired"), 409, "Room already exists");
      const now = Date.now();
      const expiresAt = now + limits.ttlDays * DAY_MS;
      const meta = {
        owner: a.owner,
        instance: crypto.randomUUID(),
        room: a.room,
        pkAuthor: a.pkAuthor,
        readTokenHash: a.readTokenHash,
        cursor: 1,
        revision: 1,
        closed: false,
        paused: false,
        createdAt: now,
        expiresAt,
        bytes,
      };
      this.ctx.storage.transactionSync(() => {
        kv.put("meta", meta);
        storeRevision(kv, meta, env);
        kv.put("revoked", []);
        kv.put("seen:" + env.header.msgId, 1);
      });
      await this.ctx.storage.setAlarm(expiresAt);
      return { room: meta.room, revision: 1, cursor: 1, expiresAt };
    }

    await this.ensureAlive(m);
    await this.checkReadToken(m, a.readToken);
    await this.authorize(m.owner);
    m = this.current(m);
    if (op === "check" || op === "view" || op === "wait") this.countFetch(m);

    if (op === "check") {
      return { cursor: m.cursor, revision: m.revision, closed: m.closed, expiresAt: m.expiresAt };
    }

    if (op === "view" || op === "wait") {
      const after = a.after ?? 0;
      ok(Number.isInteger(after) && after >= 0 && after <= m.cursor, 400, "Invalid cursor");
      if (op === "wait" && after === m.cursor && !m.closed) {
        const seconds = a.seconds ?? 20;
        ok(Number.isInteger(seconds) && seconds >= 0 && seconds <= 25, 400, "Use 0–25 seconds");
        if (seconds) {
          await new Promise((resolve) => {
            const finish = () => {
              clearTimeout(timer);
              this.listeners.delete(finish);
              resolve();
            };
            const timer = setTimeout(finish, seconds * 1000);
            this.listeners.add(finish);
          });
        }
        const refreshed = kv.get("meta");
        await this.ensureAlive(refreshed);
        await this.authorize(m.owner);
        m = this.current(m);
      }
      let end = Math.min(after + 100, m.cursor);
      let payload = 0;
      const events = [];
      for (let i = after + 1; i <= end; i++) {
        const stored = kv.get("ev:" + i);
        const ev = stored.header ? stored : { ...revision(kv, stored.revision), ...stored };
        payload += ev.ciphertext.length;
        if (payload > 4 * 1024 * 1024) {
          end = i - 1;
          break;
        }
        events.push(ev);
      }
      const version = a.version ?? m.revision;
      ok(Number.isInteger(version) && version >= 1 && version <= m.revision, 400, "Unknown revision");
      return {
        room: m.room,
        pkAuthor: m.pkAuthor,
        revision: m.revision,
        version,
        cursor: end,
        more: end < m.cursor,
        closed: m.closed,
        expiresAt: m.expiresAt,
        snapshot: op === "wait" ? undefined : revision(kv, version),
        events,
        revoked: kv.get("revoked") ?? [],
      };
    }

    if (op === "envelope") {
      const env = a.envelope;
      const bytes = new TextEncoder().encode(JSON.stringify(env ?? {})).length;
      const action = env?.header?.action;
      ok(bytes <= (action === "revise" ? TIERS[m.owner.tier].snapshotBytes : 80_000), 413, "Envelope too large");
      validateWire(env);
      const revoked = kv.get("revoked") ?? [];
      const { role } = await verifyEnvelope(m.pkAuthor, env, m.room, new Set(revoked));
      // Verification yields; never overwrite a concurrent pause, revocation or revision.
      ok(this.current(m).cursor === m.cursor, 409, "Room changed; retry");
      ok(!kv.get("seen:" + env.header.msgId), 409, "Replayed envelope");
      ok(m.cursor < 1000, 429, "Room event limit reached");

      if (action === "delete") {
        ok(role === "author", 403, "Author only");
        this.closeAll(1000, "Deleted");
        this.wake();
        await this.ctx.storage.deleteAll();
        return { deleted: true };
      }

      if (action === "revoke") {
        ok(role === "author", 403, "Author only");
        const target = env.header.targetGrantId;
        ok(typeof target === "string" && target.length >= 8, 400, "Invalid target grant ID");
        if (!revoked.includes(target)) revoked.push(target);
        const cursor = ++m.cursor;
        this.ctx.storage.transactionSync(() => {
          kv.put("revoked", revoked);
          kv.put("meta", m);
          kv.put("ev:" + cursor, { ...env, cursor, revision: m.revision });
          kv.put("seen:" + env.header.msgId, 1);
        });
        this.closeAll(4001, "Revoked", target);
        this.wake();
        this.broadcast({ type: "changed", cursor });
        return { cursor, revoked };
      }

      ok(!m.closed, 400, "Review is closed");

      if (action === "close") {
        ok(role === "author", 403, "Author only");
        m.closed = true;
        m.expiresAt = Math.min(m.expiresAt, Date.now() + TIERS[m.owner.tier].closedDays * DAY_MS);
        const cursor = ++m.cursor;
        this.ctx.storage.transactionSync(() => {
          kv.put("meta", m);
          kv.put("ev:" + cursor, { ...env, cursor, revision: m.revision });
          kv.put("seen:" + env.header.msgId, 1);
        });
        await this.ctx.storage.setAlarm(m.expiresAt);
        this.closeAll(1000, "Closed");
        this.wake();
        return { cursor, revision: m.revision, closed: true, expiresAt: m.expiresAt };
      }

      if (action === "revise") {
        ok(role === "author", 403, "Author only");
        ok(env.header.base === m.revision, 409, "Revision changed. Read before publishing.");
        m.revision++;
        const cursor = ++m.cursor;
        m.bytes += bytes;
        this.ctx.storage.transactionSync(() => {
          storeRevision(kv, m, env);
          kv.put("meta", m);
          kv.put("seen:" + env.header.msgId, 1);
        });
        this.wake();
        this.broadcast({ type: "changed", cursor });
        return { cursor, revision: m.revision, closed: false };
      }

      // comment or vote
      ok(env.header.base === m.revision, 409, "The document changed. Review the latest revision first.");
      const cursor = ++m.cursor;
      m.bytes += bytes;
      this.ctx.storage.transactionSync(() => {
        kv.put("meta", m);
        kv.put("ev:" + cursor, { ...env, cursor, revision: m.revision });
        kv.put("seen:" + env.header.msgId, 1);
      });
      this.wake();
      this.broadcast({ type: "changed", cursor });
      return { cursor, revision: m.revision, closed: false };
    }

    throw new HttpError(400, "Unknown operation");
  }
}

// One bounded queue, separate from legacy report:* records. No per-source keys.
const REPORTS = "hostedReports:v1";
export function validReport(value) {
  return typeof value?.room === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.room) &&
    ["spam", "phishing", "malware", "harassment"].includes(value.reason);
}

// Only the Worker supplies verified principals. Never derive ownership from room JSON.
export class CloudControl extends DurableObject {
  // The queue itself is the rolling quota ledger. No writes on duplicates or throttles.
  // All decisions and storage calls occur in one turn before yielding to another RPC.
  async alarm() {
    const { storage } = this.ctx;
    const now = Date.now();
    const rows = storage.kv.get(REPORTS) ?? [];
    const live = rows.filter(row => row.at + DAY_MS > now);
    if (!live.length) {
      storage.kv.delete(REPORTS);
      return;
    }
    if (live.length !== rows.length) storage.kv.put(REPORTS, live);
    await storage.setAlarm(live[0].at + DAY_MS);
  }

  async run(op, a = {}) {
    try {
      return { status: 200, body: await this.action(op, a) };
    } catch (e) {
      return failure(e);
    }
  }

  account(id) {
    const rec = this.ctx.storage.kv.get("account:" + id);
    ok(rec, 403, "Unknown account");
    ok(rec.status === "active", 403, "Account paused or revoked");
    return rec;
  }

  async action(op, a) {
    const kv = this.ctx.storage.kv;
    const enabled = () => ok(!kv.get("globalPaused"), 503, "Service paused");
    if (op === "access") {
      enabled();
      const rec = this.account(a.accountHash);
      ok(rec.tier === a.tier, 403, "Invalid owner");
      const key = kv.get("key:" + a.keyHash);
      ok(key?.accountHash === a.accountHash && key.status === "active", 403, "Key paused or revoked");
      return { ok: true };
    }

    if (op === "issueKey") {
      const { tier, accountHash } = a;
      ok(Object.hasOwn(TIERS, tier) && digest(accountHash), 403, "Verification required");
      const key = "dp_live_" + b64u(crypto.getRandomValues(new Uint8Array(24)));
      const keyHash = await sha256B64(key);
      // No awaits between checking and committing issuance/quota counters.
      enabled();
      const now = Date.now();
      const day = Math.floor(now / DAY_MS);
      const id = "account:" + accountHash;
      const rec = kv.get(id) ?? { tier, status: "active", roomsToday: 0, window: now, reqs: 0 };
      ok(rec.status === "active" && rec.tier === tier, 403, "Account paused or revoked");
      if (tier === "anonymous") ok(rec.issuedDay !== day, 429, "One key per IP per UTC day");
      rec.issuedDay = day;
      this.ctx.storage.transactionSync(() => {
        kv.put(id, rec);
        kv.put("key:" + keyHash, { accountHash, status: "active", createdAt: now });
      });
      return { key, keyHash, accountHash, tier, limits: { ...TIERS[tier], reqsPerMin: 300 } };
    }

    if (op === "checkKey") {
      ok(typeof a.key === "string" && /^dp_live_[\w-]{32}$/.test(a.key), 401, "API key required");
      const keyHash = await sha256B64(a.key);
      enabled();
      const key = kv.get("key:" + keyHash);
      ok(key?.accountHash, 401, "Unknown API key");
      ok(key.status === "active", 403, "API key paused or revoked");
      const { accountHash } = key;
      const rec = this.account(accountHash);
      const now = Date.now();
      if (now - rec.window >= 60_000) {
        rec.window = now;
        rec.reqs = 0;
      }
      ok(rec.reqs < 300, 429, "Rate limit exceeded (300/min)");
      rec.reqs++;
      const day = Math.floor(now / DAY_MS);
      if (rec.day !== day) {
        rec.day = day;
        rec.roomsToday = 0;
      }
      // Reserve before forwarding: invalid create attempts also consume quota.
      if (a.create) {
        ok(rec.roomsToday < TIERS[rec.tier].roomsPerDay, 429, "Daily room limit reached");
        rec.roomsToday++;
      }
      kv.put("account:" + accountHash, rec);
      return { tier: rec.tier, accountHash, keyHash };
    }

    if (op === "pause") {
      ok(typeof a.paused === "boolean" || a.revoke === true, 400, "Specify pause or revoke");
      if (a.scope === "global") {
        ok(typeof a.paused === "boolean" && !a.revoke, 400, "Specify pause");
        kv.put("globalPaused", a.paused);
        return { scope: a.scope, paused: a.paused };
      }
      ok(["key", "account"].includes(a.scope) && digest(a.target), 400, "Invalid target");
      const id = a.scope + ":" + a.target;
      const rec = kv.get(id);
      ok(rec, 404, "Unknown target");
      ok(rec.status !== "revoked", 409, "Already revoked");
      rec.status = a.revoke === true ? "revoked" : a.paused ? "paused" : "active";
      kv.put(id, rec);
      return { scope: a.scope, target: a.target, status: rec.status };
    }

    if (op === "hostedReport") {
      enabled();
      ok(validReport(a) && digest(a.source), 400, "Invalid report");
      const now = Date.now();
      const rows = (kv.get(REPORTS) ?? []).filter(row => row.at + DAY_MS > now);
      if (rows.length >= 100 || rows.some(row => row.room === a.room && row.reason === a.reason) ||
          rows.filter(row => row.source === a.source).length >= 3) return {};
      rows.push({ room: a.room, reason: a.reason, source: a.source, at: now });
      kv.put(REPORTS, rows);
      if (rows.length === 1) await this.ctx.storage.setAlarm(now + DAY_MS);
      return {};
    }

    if (op === "report") {
      ok(typeof a.room === "string" && /^[0-9a-f-]{36}$/.test(a.room), 400, "Invalid room");
      const id = crypto.randomUUID();
      // Never retain free-form reports: they can include review links or content.
      kv.put("report:" + id, { id, room: a.room, at: Date.now() });
      return { received: true, id };
    }
    throw new HttpError(400, "Unknown control op");
  }
}
