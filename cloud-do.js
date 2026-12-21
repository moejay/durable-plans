// Zero-knowledge EncryptedRoom DO + CloudControl DO (keys, quotas, pauses, abuse reports).
import { DurableObject } from "cloudflare:workers";
import { sha256B64, verifyEnvelope, b64u } from "./crypto.js";

const DAY_MS = 86_400_000;
const CREATE_TTL_DAYS = 30;
const CLOSED_TTL_DAYS = 7;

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
      if (ws !== except) {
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

  async alarm() {
    const kv = this.ctx.storage.kv;
    const meta = kv.get("meta");
    if (!meta || Date.now() >= meta.expiresAt) {
      this.closeAll(1000, "Expired");
      this.wake();
      await this.ctx.storage.deleteAll();
    } else {
      await this.ctx.storage.setAlarm(meta.expiresAt);
    }
  }

  async ensureAlive(meta) {
    ok(meta, 404, "Unknown review");
    if (Date.now() >= meta.expiresAt) {
      this.closeAll(1000, "Expired");
      this.wake();
      await this.ctx.storage.deleteAll();
      throw new HttpError(410, "This review has expired and been deleted.");
    }
    ok(!meta.paused, 503, "This review is temporarily paused.");
  }

  async checkReadToken(meta, token) {
    ok(typeof token === "string" && token.length >= 16, 403, "Missing read token");
    const hash = await sha256B64(token);
    ok(hash === meta.readTokenHash, 403, "Invalid read token");
  }

  fetch(req) {
    const meta = this.ctx.storage.kv.get("meta");
    if (!meta || meta.closed || meta.paused || Date.now() >= meta.expiresAt || this.peers.size >= 32) {
      return new Response(null, { status: 403 });
    }
    const [client, ws] = Object.values(new WebSocketPair());
    ws.accept();
    const peer = { id: crypto.randomUUID(), authed: false, grantId: null };
    this.peers.set(ws, peer);
    const leave = () => {
      if (this.peers.delete(ws) && peer.authed) {
        this.broadcast({ type: "leave", id: peer.id });
      }
    };
    ws.addEventListener("close", leave);
    ws.addEventListener("error", leave);
    let last = 0;
    ws.addEventListener("message", async ({ data }) => {
      try {
        if (typeof data !== "string" || data.length > 4096) throw Error();
        const msg = JSON.parse(data);
        if (!peer.authed) {
          if (msg.type !== "auth" || typeof msg.rt !== "string") throw Error();
          const cur = this.ctx.storage.kv.get("meta");
          if (!cur || cur.paused || Date.now() >= cur.expiresAt) throw Error();
          if ((await sha256B64(msg.rt)) !== cur.readTokenHash) throw Error();
          const revoked = new Set(this.ctx.storage.kv.get("revoked") ?? []);
          if (msg.grantId && revoked.has(msg.grantId)) throw Error();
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
      return { status: e.status ?? 400, body: { error: e.message } };
    }
  }

  async action(op, a) {
    const kv = this.ctx.storage.kv;
    const m = kv.get("meta");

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
      ok(!m, 409, "Room already exists");
      ok(typeof a.room === "string" && /^[0-9a-f-]{36}$/.test(a.room), 400, "Invalid room ID");
      ok(typeof a.pkAuthor === "string" && a.pkAuthor.length >= 32, 400, "Invalid author public key");
      ok(typeof a.readTokenHash === "string" && a.readTokenHash.length >= 32, 400, "Invalid read token hash");
      const env = a.envelope;
      const bytes = new TextEncoder().encode(JSON.stringify(env ?? {})).length;
      ok(bytes <= 650_000, 413, "Encrypted snapshot exceeds 650 KB limit");
      const { role } = await verifyEnvelope(a.pkAuthor, env, a.room);
      ok(role === "author" && env.header.action === "revise", 403, "Creation requires author revision envelope");
      const now = Date.now();
      const expiresAt = now + CREATE_TTL_DAYS * DAY_MS;
      const meta = {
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
        kv.put("rev:1", env);
        kv.put("ev:1", { cursor: 1, revision: 1, ...env });
        kv.put("revoked", []);
        kv.put("seen:" + env.header.msgId, 1);
      });
      await this.ctx.storage.setAlarm(expiresAt);
      return { room: meta.room, revision: 1, cursor: 1, expiresAt };
    }

    await this.ensureAlive(m);
    await this.checkReadToken(m, a.readToken);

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
        Object.assign(m, refreshed);
      }
      const end = Math.min(after + 100, m.cursor);
      const events = [];
      for (let i = after + 1; i <= end; i++) {
        const ev = kv.get("ev:" + i);
        if (ev) events.push(ev);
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
        snapshot: op === "wait" ? undefined : kv.get("rev:" + version),
        events,
        revoked: kv.get("revoked") ?? [],
      };
    }

    if (op === "envelope") {
      const env = a.envelope;
      const bytes = new TextEncoder().encode(JSON.stringify(env ?? {})).length;
      const revoked = kv.get("revoked") ?? [];
      const { role } = await verifyEnvelope(m.pkAuthor, env, m.room, new Set(revoked));
      const action = env.header.action;
      ok(bytes <= (action === "revise" ? 650_000 : 80_000), 413, "Envelope too large");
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
          kv.put("ev:" + cursor, { cursor, revision: m.revision, ...env });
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
        m.expiresAt = Math.min(m.expiresAt, Date.now() + CLOSED_TTL_DAYS * DAY_MS);
        const cursor = ++m.cursor;
        this.ctx.storage.transactionSync(() => {
          kv.put("meta", m);
          kv.put("ev:" + cursor, { cursor, revision: m.revision, ...env });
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
          kv.put("rev:" + m.revision, env);
          kv.put("meta", m);
          kv.put("ev:" + cursor, { cursor, revision: m.revision, ...env });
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
        kv.put("ev:" + cursor, { cursor, revision: m.revision, ...env });
        kv.put("seen:" + env.header.msgId, 1);
      });
      this.wake();
      this.broadcast({ type: "changed", cursor });
      return { cursor, revision: m.revision, closed: false };
    }

    throw new HttpError(400, "Unknown operation");
  }
}

export class CloudControl extends DurableObject {
  async run(op, a = {}) {
    try {
      return { status: 200, body: await this.action(op, a) };
    } catch (e) {
      return { status: e.status ?? 400, body: { error: e.message } };
    }
  }

  async action(op, a) {
    const kv = this.ctx.storage.kv;

    if (op === "challenge") {
      // Lightweight bot-check nonce for local workerd; replaced by Turnstile verification when CF_TURNSTILE_SECRET is set.
      const token = "bot_" + b64u(crypto.getRandomValues(new Uint8Array(18)));
      kv.put("bot:" + token, Date.now() + 300_000);
      return { challenge: token, mode: "local-turnstile-sim" };
    }

    if (op === "issueKey") {
      ok(!kv.get("globalPaused"), 503, "Service is temporarily paused.");
      const tok = a.botToken;
      ok(typeof tok === "string" && tok.length >= 10, 400, "Complete bot verification first");
      if (!a.turnstileVerified) {
        const exp = kv.get("bot:" + tok);
        ok(exp && Date.now() < exp, 403, "Invalid or expired bot verification");
        kv.delete("bot:" + tok);
      }
      const raw = "dp_live_" + b64u(crypto.getRandomValues(new Uint8Array(24)));
      const hash = await sha256B64(raw);
      const now = Date.now();
      kv.put("key:" + hash, {
        status: "active",
        createdAt: now,
        day: new Date(now).toISOString().slice(0, 10),
        roomsToday: 0,
        window: now,
        reqs: 0,
      });
      return {
        key: raw,
        keyHash: hash,
        limits: { roomsPerDay: 20, reqsPerMin: 300 },
        note: "Shown once. Only its SHA-256 hash is stored.",
      };
    }

    if (op === "checkKey") {
      ok(!kv.get("globalPaused"), 503, "Service is temporarily paused.");
      ok(typeof a.key === "string" && a.key.startsWith("dp_live_"), 401, "API key required");
      const hash = await sha256B64(a.key);
      const rec = kv.get("key:" + hash);
      ok(rec, 401, "Unknown API key");
      ok(rec.status === "active", 403, "API key is paused or revoked");
      const now = Date.now();
      if (now - rec.window >= 60_000) {
        rec.window = now;
        rec.reqs = 0;
      }
      ok(rec.reqs < 300, 429, "Rate limit exceeded (300/min)");
      rec.reqs++;
      const today = new Date(now).toISOString().slice(0, 10);
      if (rec.day !== today) {
        rec.day = today;
        rec.roomsToday = 0;
      }
      if (a.create) {
        ok(rec.roomsToday < 20, 429, "Daily room limit reached (20/day)");
        rec.roomsToday++;
      }
      kv.put("key:" + hash, rec);
      return { ok: true, keyHash: hash, remainingRooms: 20 - rec.roomsToday };
    }

    if (op === "pause") {
      if (a.scope === "global") {
        kv.put("globalPaused", !!a.paused);
        return { scope: "global", paused: !!a.paused };
      }
      if (a.scope === "key") {
        const rec = kv.get("key:" + a.target);
        ok(rec, 404, "Unknown key hash");
        rec.status = a.paused ? "paused" : "active";
        kv.put("key:" + a.target, rec);
        return { scope: "key", target: a.target, status: rec.status };
      }
      throw new HttpError(400, "Unknown pause scope");
    }

    if (op === "report") {
      const id = crypto.randomUUID();
      const reason = typeof a.reason === "string" ? a.reason.trim().slice(0, 200) : "";
      ok(reason.length >= 3, 400, "Provide a brief reason");
      kv.put("report:" + id, {
        id,
        room: typeof a.room === "string" ? a.room.slice(0, 64) : null,
        reason,
        at: Date.now(),
      });
      return { received: true, id };
    }

    throw new HttpError(400, "Unknown control op");
  }
}
