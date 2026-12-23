import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { build } from "esbuild";
import workerd from "workerd";

// Only this test entry point supplies edge metadata, bindings and offline provider I/O.
export async function startServer(cwd, hosted = false) {
  const config = JSON.parse(readFileSync("wrangler.json", "utf8"));
  if (hosted) delete config.exports.Session;
  const entry = hosted ? "./hosted.js" : "./worker.js";
  writeFileSync(join(cwd, "wrangler.json"), JSON.stringify({ ...config, main: "worker.js" }));
  await build({
    bundle: true, format: "esm", external: ["cloudflare:workers"], outfile: join(cwd, "worker.js"),
    loader: { ".woff2": "binary" }, inject: ["fixtures/offline-providers.js"],
    stdin: { resolveDir: process.cwd(), contents: `
      import worker from "${entry}";
      export * from "${entry}";
      export default { fetch(req, env, ctx) {
        if (new URL(req.url).pathname === "/api/keys") {
          req = new Request(req);
          req.headers.set("CF-Connecting-IP", "192.0.2.1");
        }
        // Emulate TLS termination on the loopback-only fixture, not in the Worker.
        const local = new URL(req.url);
        const canonical = "https://127.0.0.1:" + local.port;
        if (${hosted}) {
          req = new Request(req.url.replace(/^http:/, "https:"), req);
          if (req.headers.get("Origin") === local.origin) req.headers.set("Origin", canonical);
        }
        return worker.fetch(req, {
          CANONICAL_ORIGIN: canonical,
          ACCOUNT_HASH_SECRET: "a".repeat(32), ADMIN_SECRET: "fixture-admin",
          CF_TURNSTILE_SITE_KEY: "fixture-site", CF_TURNSTILE_SECRET: "fixture-secret",
          GITHUB_CLIENT_ID: "fixture-app", GITHUB_CLIENT_SECRET: "fixture-client",
        }, ctx);
      } };
    ` },
  });
  // CI skips postinstall, leaving a JS shim that doesn't forward control fd 3.
  const child = spawn(workerd.default, [
    "serve", "--control-fd", "3", "--socket-addr", "http=127.0.0.1:0", "wrangler.json",
  ], { cwd, env: { PWD: cwd }, stdio: ["ignore", "ignore", "inherit", "pipe"] });
  const exited = once(child, "exit");
  const close = async () => { child.kill(); await exited; };
  const lines = createInterface({ input: child.stdio[3] });
  try {
    const [line] = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(10000) }),
      exited.then(() => { throw Error("workerd exited before binding"); }),
    ]);
    const { port } = JSON.parse(line);
    if (!Number.isInteger(port) || port <= 0) throw Error("Missing workerd port");
    return { origin: `http://127.0.0.1:${port}`, close };
  } catch (error) {
    await close();
    throw error;
  } finally {
    lines.close();
  }
}
