import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";

// Run the actual SQLite DO in isolation, using a disposable loopback port and storage.
test("signed view and wait retain DO-assigned event metadata", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "dp-room-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "wrangler.json"), JSON.stringify({
    name: "room-test", main: "worker.js", no_bundle: true, compatibility_date: "2026-10-01",
    exports: {
      CloudControl: { type: "durable-object", storage: "sqlite" },
      EncryptedRoom: { type: "durable-object", storage: "sqlite" },
    },
  }));
  await build({
    bundle: true, format: "esm", external: ["cloudflare:workers"], outfile: join(cwd, "worker.js"),
    stdin: { resolveDir: process.cwd(), contents: `
      export { CloudControl, EncryptedRoom } from "./cloud-do.js";
      import { genIdentity, genRoomKey, deriveRoomKeys, mintGrant, encryptEnvelope, openView } from "./crypto.js";
      export default { async test(ctrl, env, ctx) {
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
        async function rejectMetadata(op, args) {
          for (const field of ["cursor", "revision"]) {
            const envelope = { ...args.envelope, [field]: 88 };
            if ((await stub.run(op, { ...args, envelope })).status !== 400)
              throw Error(op + ": expected rejection of " + field);
          }
        }
        const snapshot = await encryptEnvelope(contentKey, author.privateKey, null,
          { room, action: "revise" }, { kind: "created", title: "First" });
        await rejectMetadata("create", { ...create, envelope: snapshot });
        await run("create", { ...create, envelope: snapshot });
        const comment = await encryptEnvelope(contentKey, user.privateKey, grant,
          { room, action: "comment", base: 1 }, { kind: "comment", message: "OK" });
        await rejectMetadata("envelope", { readToken, envelope: comment });
        const accepted = await run("envelope", { readToken, envelope: comment });
        if (accepted.cursor !== 2 || accepted.revision !== 1) throw Error("unexpected write result");
        for (const op of ["view", "wait"]) {
          const wait = op === "wait";
          const after = wait ? 1 : 0;
          const raw = await run(op, { readToken, after, seconds: 0 });
          if (raw.events.length !== 2 - after || raw.events.some((e, i) =>
            e.cursor !== after + i + 1 || e.revision !== 1)) throw Error(op + ": wrong stored metadata");
          const { events, snap } = await openView(contentKey, raw, room, { pkAuthor, wait });
          const last = events.at(-1);
          if (last.message !== "OK" || last.id !== 2 || last.revision !== 1 ||
              (wait ? snap !== null : snap.title !== "First")) throw Error(op + ": wrong decrypted result");
        }
      } };
    ` },
  });
  execFileSync(resolve("node_modules/.bin/workerd"), ["test", "--socket-addr", "http=localhost:0", "wrangler.json"], {
    cwd, env: { ...process.env, PWD: cwd }, timeout: 20000,
  });
});
