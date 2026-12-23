import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { deriveRoomKeys, encryptEnvelope, genIdentity, genRoomKey } from "../crypto.js";
import { startServer } from "../fixtures/e2ee-server.js";

const bytes = envelope => Buffer.byteLength(JSON.stringify(envelope));

async function snapshot(author, contentKey, room, base, size) {
  const id = crypto.randomUUID();
  const sign = (padding, extra = 0) => encryptEnvelope(contentKey, author.privateKey, null,
    { room, base, msgId: id + "a".repeat(extra), action: "revise" }, { padding: "x".repeat(padding) });
  // Each three plaintext bytes add four base64 characters. Fill the remainder
  // in the signed message ID so even the +1 envelope is valid on the wire.
  const spare = size - bytes(await sign(0));
  const envelope = await sign(3 * Math.floor(spare / 4), spare % 4);
  assert.equal(bytes(envelope), size);
  return envelope;
}

async function live(url, readToken) {
  const ws = new WebSocket(url.replace("http:", "ws:"));
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error("WebSocket auth timed out")), 5000);
      ws.onopen = () => ws.send(JSON.stringify({ type: "auth", rt: readToken }));
      ws.onmessage = event => resolve(JSON.parse(event.data).type);
      ws.onclose = event => resolve(event.code);
      ws.onerror = () => reject(Error("WebSocket failed"));
    });
  } finally {
    clearTimeout(timer);
    ws.close();
  }
}

for (const [tier, proof, cap, attempts] of [
  ["anonymous", { botToken: "fixture-first" }, 256 * 1024, 3],
  ["github", { githubToken: "gho_fixture" }, 2 * 1024 * 1024, 20],
]) {
  test(`${tier}: create attempts, serialized snapshots and shared room fetches`, async t => {
    const dir = mkdtempSync(resolve("dist/quota-"));
    let server;
    t.after(async () => {
      try { await server?.close(); }
      finally { rmSync(dir, { recursive: true, force: true }); }
    });
    server = await startServer(dir);
    const room = crypto.randomUUID();
    const author = await genIdentity();
    const { contentKey, readToken, readTokenHash } = await deriveRoomKeys(genRoomKey());
    const url = `${server.origin}/e/${room}/`;
    const issue = async () => {
      const response = await fetch(`${server.origin}/api/keys`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(proof),
      });
      assert.equal(response.status, 200);
      return (await response.json()).key;
    };
    let key = await issue();
    async function call(op, status, data) {
      const auth = op === "create" ? { Authorization: `Bearer ${key}` } : { "X-Read-Token": readToken };
      const response = await fetch(url + op, {
        method: data ? "POST" : "GET", headers: { "Content-Type": "application/json", ...auth },
        body: JSON.stringify(data),
      });
      await response.arrayBuffer();
      assert.equal(response.status, status, `${op}: expected ${status}, got ${response.status}`);
    }

    for (const base of [0, 1]) {
      for (const size of [cap + 1, cap]) {
        const envelope = await snapshot(author, contentKey, room, base, size);
        const status = size > cap ? 413 : 200;
        if (base === 0) await call("create", status, { pkAuthor: author.pkB64, readTokenHash, envelope });
        else await call("envelope", status, { envelope });
      }
    }

    // One oversized attempt and one success already spent. A second key for
    // the same GitHub account must inherit both charges.
    if (tier === "github") {
      const next = await issue();
      assert.ok(next && next !== key);
      key = next;
    }
    for (let i = 2; i < attempts; i++) await call("create", 409, {});
    await call("create", 429, {});

    const wait = "wait?seconds=0&after=2";
    await call("view", 200);
    await call(wait, 200);
    assert.equal(await live(url + "live", readToken), "ready");
    for (let i = 3; i < 1000; i++) await call("check", 200);
    for (const op of ["check", "view", wait]) await call(op, tier === "anonymous" ? 429 : 200);
    assert.equal(await live(url + "live", readToken), tier === "anonymous" ? 1008 : "ready");
  });
}
