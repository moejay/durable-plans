import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";

// Run the actual SQLite DO in isolation, using a disposable loopback port and storage.
test("Turnstile preflight and v1 room admission (npm run build first)", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "dp-room-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "wrangler.json"), JSON.stringify({
    name: "room-test", main: "worker.js", no_bundle: true, compatibility_date: "2026-10-01",
    exports: { CloudControl: { type: "durable-object", storage: "sqlite" }, EncryptedRoom: { type: "durable-object", storage: "sqlite" } },
  }));
  await build({
    loader: { ".woff2": "binary" }, define: { fetch: "offlineFetch" },
    banner: { js: "let calls = 0; function offlineFetch() { calls++; throw Error('offline'); }" },
    bundle: true, format: "esm", external: ["cloudflare:workers"], outfile: join(cwd, "worker.js"),
    stdin: { resolveDir: process.cwd(), contents: `
      import worker from "./worker.js";
      import hosted from "./hosted.js";
      export { CloudControl, EncryptedRoom } from "./cloud-do.js";
      import { genIdentity, genRoomKey, deriveRoomKeys, mintGrant, encryptEnvelope, decryptEnvelope } from "./crypto.js";
      export default { async test(ctrl, env, ctx) {
        const ready = { ACCOUNT_HASH_SECRET: "a".repeat(32), CF_TURNSTILE_SITE_KEY: "site", CF_TURNSTILE_SECRET: "test" };
        const canonical = "https://pair.invalid";
        const roomPath = "/e/" + crypto.randomUUID();
        const expect = async (status, url, settings = {}, init = {}) => {
          const response = await hosted.fetch(new Request(url, init), { CANONICAL_ORIGIN: canonical, ...settings }, ctx);
          if (response.status !== status) throw Error("unexpected hosted status " + response.status);
        };
        await expect(200, canonical + roomPath);
        for (const value of [undefined, "", canonical + "/", "https://other.invalid"])
          await expect(403, canonical + roomPath, { CANONICAL_ORIGIN: value });
        await expect(403, "http://pair.invalid" + roomPath, { CANONICAL_ORIGIN: "http://pair.invalid" });
        await expect(404, canonical + "/Manrope-latin.woff2?");
        const upgrade = { headers: { Upgrade: "websocket" } };
        await expect(404, canonical + roomPath.replace("/e/", "/r/") + "/live", {}, upgrade);
        await expect(404, canonical + roomPath, {}, upgrade);
        await expect(403, canonical + roomPath + "/live", {}, upgrade);
        await expect(401, canonical + roomPath + "/create", {}, { method: "POST" });
        await expect(503, canonical + "/api/challenge");
        for (const body of [{ botToken: "offline" }, { githubToken: "gho_offline" }]) {
          await expect(503, canonical + "/api/keys", {
            ACCOUNT_HASH_SECRET: ready.ACCOUNT_HASH_SECRET, GITHUB_CLIENT_ID: "fixture-app",
            GITHUB_CLIENT_SECRET: " ", CF_TURNSTILE_SITE_KEY: "site",
          }, { method: "POST", headers: { "CF-Connecting-IP": "192.0.2.1" }, body: JSON.stringify(body) });
        }
        if (calls) throw Error("incomplete hosted settings reached a provider");
        const challenge = settings => worker.fetch(new Request("http://localhost/api/challenge"), settings, ctx);
        const issue = settings => worker.fetch(new Request("http://localhost/api/keys", {
          method: "POST", headers: { "CF-Connecting-IP": "192.0.2.1", "Content-Type": "application/json" },
          body: JSON.stringify({ botToken: "offline" }),
        }), settings, ctx);
        for (const key of Object.keys(ready)) {
          for (const value of [undefined, " ", 42, ...(key === "ACCOUNT_HASH_SECRET" ? ["a".repeat(31)] : [])]) {
            const settings = { ...ready, [key]: value };
            if ((await challenge(settings)).status !== 503 || (await issue(settings)).status !== 503 || calls)
              throw Error("incomplete settings accepted: " + key);
          }
        }
        if ((await challenge(ready)).status !== 200 || (await issue(ready)).status !== 503 || calls !== 1)
          throw Error("complete settings must reach offline verifier exactly once");
        const room = crypto.randomUUID();
        const stub = ctx.exports.EncryptedRoom.getByName(room);
        const { contentKey, readToken, readTokenHash } = await deriveRoomKeys(genRoomKey());
        const author = await genIdentity(), user = await genIdentity();
        const pkAuthor = author.pkB64;
        const grant = await mintGrant(author.privateKey, { room, role: "contributor", pk: user.pkB64 });
        async function run(op, args) {
          const { status, body } = await stub.run(op, args);
          if (status !== 200) throw Error(op + ": " + body.error);
          return body;
        }
        const control = ctx.exports.CloudControl.getByName("global");
        const issued = await control.run("issueKey", { tier: "github", accountHash: author.pkB64 });
        const checked = await control.run("checkKey", { key: issued.body.key, create: true });
        if (checked.status !== 200) throw Error("owner verification failed");
        const create = { owner: checked.body, room, pkAuthor, readTokenHash };
        async function invalid(op, args) {
          if ((await stub.run(op, args)).status !== 400) throw Error(op + ": expected rejection");
        }
        for (const fields of [{ base: 1 }, { base: -1 }, { epoch: 2 }]) {
          const envelope = await encryptEnvelope(contentKey, author.privateKey, null,
            { room, action: "revise", ...fields }, { kind: "created" });
          await invalid("create", { ...create, envelope });
        }
        const snapshot = await encryptEnvelope(contentKey, author.privateKey, null,
          { room, action: "revise" }, { kind: "created", title: "First", padding: "x".repeat(600000) });
        const forged = { ...checked.body, keyHash: user.pkB64 };
        if ((await stub.run("create", { ...create, owner: forged, envelope: snapshot })).status !== 403)
          throw Error("unverified owner accepted");
        await invalid("create", { ...create, envelope: { ...snapshot, cursor: 88, revision: 77 } });
        await run("create", { ...create, envelope: snapshot });
        const future = await mintGrant(author.privateKey, { room, role: "contributor", pk: user.pkB64, epoch: 2 });
        await invalid("envelope", { readToken, envelope: await encryptEnvelope(contentKey, user.privateKey,
          future, { room, action: "comment", base: 1 }, { kind: "comment" }) });
        const comment = await encryptEnvelope(contentKey, user.privateKey, grant,
          { room, action: "comment", base: 1 }, { kind: "comment", message: "OK" });
        await invalid("envelope", { readToken, envelope: { ...comment, cursor: 99, revision: 66 } });
        const accepted = await run("envelope", { readToken, envelope: comment });
        if (accepted.cursor !== 2 || accepted.revision !== 1) throw Error("unexpected write result");
        for (const op of ["view", "wait"]) {
          const wait = op === "wait";
          const after = wait ? 1 : 0;
          const raw = await run(op, { readToken, after, seconds: 0 });
          if (raw.events.length !== 2 - after || raw.events.some((e, i) =>
            e.cursor !== after + i + 1 || e.revision !== 1)) throw Error(op + ": wrong stored metadata");
          if (!wait && (await decryptEnvelope(contentKey, raw.snapshot)).padding.length !== 600000)
            throw Error("chunked snapshot mismatch");
          if ((await decryptEnvelope(contentKey, raw.events.at(-1))).message !== "OK") throw Error(op);
        }
      } };
    ` },
  });
  execFileSync(resolve("node_modules/.bin/workerd"), ["test", "--socket-addr", "http=localhost:0", "wrangler.json"], {
    cwd, env: { ...process.env, PWD: cwd }, timeout: 20000,
  });
});
