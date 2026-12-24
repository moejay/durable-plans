import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";

// Run the actual SQLite DO in isolation, using a disposable loopback port and storage.
test("opt-in hosted reports: validation, dedup, rolling caps and expiry", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "dp-reports-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "wrangler.json"), JSON.stringify({
    name: "report-test", main: "worker.js", no_bundle: true, compatibility_date: "2026-10-01",
    exports: { CloudControl: { type: "durable-object", storage: "sqlite" }, EncryptedRoom: { type: "durable-object", storage: "sqlite" } },
  }));
  await build({
    loader: { ".woff2": "binary" }, define: { fetch: "offlineFetch" },
    banner: { js: "let calls = 0; function offlineFetch() { calls++; throw Error('offline'); }" },
    bundle: true, format: "esm", external: ["cloudflare:workers"], outfile: join(cwd, "worker.js"),
    stdin: { resolveDir: process.cwd(), contents: `
      import hosted from "./hosted.js";
      import { CloudControl as Base } from "./cloud-do.js";
      export { EncryptedRoom } from "./cloud-do.js";
      const key = "hostedReports:v1";
      const day = 86400000;
      const check = (ok, label) => { if (!ok) throw Error(label); };
      // Inspection and clock ageing exist only in this disposable test bundle.
      export class CloudControl extends Base {
        async inspect() {
          const rows = this.ctx.storage.kv.get(key) ?? [];
          if (rows.length) check(await this.ctx.storage.getAlarm() === rows[0].at + day, "deadline");
          for (const row of rows) {
            check(Object.keys(row).sort().join() === "at,reason,room,source", "unexpected metadata");
            check(/^[A-Za-z0-9_-]{43}$/.test(row.source), "source not pseudonymous");
          }
          return rows.length;
        }
        async expire(count) {
          const rows = this.ctx.storage.kv.get(key);
          for (const row of rows.slice(0, count)) row.at -= day;
          this.ctx.storage.kv.put(key, rows);
          await this.ctx.storage.deleteAlarm();
          await this.alarm();
        }
      }
      export default { async test(ctrl, env, ctx) {
        const origin = "https://pair.invalid";
        const config = { CANONICAL_ORIGIN: origin, ACCOUNT_HASH_SECRET: "a".repeat(32), HOSTED_REPORTS: "enabled",
          ROOMS: { getByName() { throw Error("unexpected room lookup"); } } };
        const control = ctx.exports.CloudControl.getByName("global");
        const report = () => ({ room: crypto.randomUUID(), reason: "spam" });
        const first = report();
        const send = async (status, body, ip = 1, settings = {}, headers = {}, path = "/api/report") => {
          const res = await hosted.fetch(new Request(origin + path, {
            method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2." + ip, ...headers },
            body: typeof body === "string" ? body : JSON.stringify(body),
          }), { ...config, ...settings }, ctx);
          check(res.status === status, "expected " + status + " got " + res.status);
          if (status === 202) check(await res.text() === JSON.stringify({ received: true }), "non-generic response");
        };
        for (const flag of [undefined, true, "true", "disabled"]) await send(404, first, 1, { HOSTED_REPORTS: flag });
        await send(503, first, 1, { ACCOUNT_HASH_SECRET: "" });
        await send(503, first, 1, {}, { "CF-Connecting-IP": "", "X-Forwarded-For": "192.0.2.1" });
        await send(404, first, 1, {}, {}, "/api/admin/pause");
        await send(404, first, 1, {}, {}, "/api/report?x=1");
        await send(403, first, 1, {}, { Origin: "null" });
        await send(415, first, 1, {}, { "Content-Type": "text/plain" });
        await send(413, JSON.stringify(first).padEnd(129));
        for (const bad of [null, [], "{", { ...first, text: "x" }, { ...first, reason: "https://example.invalid" },
          { ...first, room: "-".repeat(36) }, { ...first, reason: ["spam"] }, { room: first.room },
          '{"reason":"x",' + JSON.stringify(first).slice(1)]) await send(400, bad);
        check(await control.inspect() === 0, "invalid input persisted");
        await send(202, JSON.stringify(first).padEnd(128));
        await Promise.all(Array.from({ length: 10 }, (_, i) => send(202, first, i + 1)));
        check(await control.inspect() === 1, "duplicate persisted");
        await Promise.all(Array.from({ length: 8 }, () => send(202, report())));
        check(await control.inspect() === 3, "source limit");
        for (let i = 2; i <= 105; i++) await send(202, report(), i);
        check(await control.inspect() === 100, "global limit");
        await control.expire(3);
        check(await control.inspect() === 97, "partial expiry");
        await send(202, first);
        check(await control.inspect() === 98, "capacity not restored");
        await control.expire(98);
        check(await control.inspect() === 0, "cleanup");
        check(calls === 0, "provider I/O");
      } };
    ` },
  });
  execFileSync(resolve("node_modules/.bin/workerd"), ["test", "--socket-addr", "http=localhost:0", "wrangler.json"], {
    cwd, env: { ...process.env, PWD: cwd }, timeout: 20000,
  });
});
