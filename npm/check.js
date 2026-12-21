// Run only against a disposable local workerd.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

const cwd = mkdtempSync(join(import.meta.dirname, "test install-"));
const origin = "http://127.0.0.1:8787";
const home = join(cwd, "author");
const reviewer = join(cwd, "reviewer");
const bin = join(cwd, "node_modules/.bin/durable-plans-mcp");
const env = { ...process.env, DURABLE_PLANS_ORIGIN: origin, DURABLE_PLANS_HOME: home, DURABLE_PLANS_KEY: "" };
function run(args, input, status = 0) {
  const p = spawnSync(bin, args, { cwd, env, input, encoding: "utf8", timeout: 10000 });
  assert.ok(!/dp_live_|#v1\.|roomKey|skAuthor|ciphertext|SyntaxError|\n +at /.test(p.stdout + p.stderr));
  assert.equal(p.status, status);
  return p.stdout.trim();
}
function rpc(method, params) {
  return JSON.parse(run([], JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n")).result;
}
function tool(name, args, error) {
  const result = rpc("tools/call", { name, arguments: args });
  const text = result.content[0].text;
  assert.equal(result.isError, !!error, name);
  if (error) return assert.ok(error.test(text));
  return JSON.parse(text);
}
function privateFile(path) {
  assert.equal(statSync(path).mode & 0o777, 0o600);
  return JSON.parse(readFileSync(path, "utf8"));
}
try {
  const [pack] = JSON.parse(execFileSync("npm", ["pack", "--offline", "--json", "--pack-destination", cwd], { cwd: import.meta.dirname }));
  assert.deepEqual(pack.files.map(f => f.path).sort(), ["LICENSE", "README.md", "crypto.js", "mcp-bridge.js", "package.json", "store.js"]);
  execFileSync("npm", ["install", "--prefix", cwd, "--offline", "--no-audit", "--no-fund", "--ignore-scripts", "./" + pack.filename], { cwd });
  assert.ok(!JSON.parse(readFileSync(join(cwd, "node_modules/durable-plans-mcp/package.json"))).dependencies);
  assert.equal(rpc("initialize").serverInfo.version, pack.version);
  assert.equal(rpc("tools/list").tools.length, 12);
  assert.equal(JSON.parse(run([], "{dp_live_invalid\n")).error.code, -32700);
  run(["login"], "dp_live_invalid", 1);
  const input = { title: "Test", documents: [{ path: "Test.md", content: "hello" }] };
  const missing = rpc("tools/call", { name: "session_create", arguments: input });
  assert.ok(missing.isError && missing.content[0].text ===
    "No Durable Pair API key configured. Set DURABLE_PLANS_KEY or save service.json.");
  const { challenge } = await (await fetch(origin + "/api/challenge")).json();
  const { key } = await (await fetch(origin + "/api/keys", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ botToken: challenge }),
  })).json();
  // Fail before any transport can start, even with a valid injected key.
  const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "session_create", arguments: input } }) + "\n";
  const guard = "data:text/javascript," + encodeURIComponent(
    "globalThis.fetch = globalThis.WebSocket = function () { process.exit(99); };"
  );
  const pin = ["--approved-origin", origin];
  for (const [args, inherited] of [
    [[], origin],
    [pin, "https://127.0.0.1:8787"],
    [pin, "http://localhost:8787"],
    [pin, "http://127.0.0.1:8788"],
  ]) {
    const p = spawnSync(process.execPath, ["--import", guard, bin, ...args], {
      cwd, input: request, encoding: "utf8", timeout: 10000,
      env: { ...env, DURABLE_PLANS_KEY: key, DURABLE_PLANS_ORIGIN: inherited },
    });
    assert.equal(p.status, 1);
    assert.ok(!p.stdout && p.stderr.startsWith("Origin not approved.") && !p.stderr.includes(key));
  }
  env.DURABLE_PLANS_KEY = key;
  const created = JSON.parse(run(pin, request)).result;
  assert.ok(created.isError === false);
  env.DURABLE_PLANS_KEY = "";
  assert.ok(!run(["login"], key));
  assert.ok(privateFile(join(home, "service.json")).key === key);
  const { id, readerReview, contributorReview, contributorGrantId } = tool("session_create", input);
  const room = join(home, "rooms", id + ".json");
  assert.ok(privateFile(room).roomKey);
  const { url } = privateFile(join(home, "links", ...contributorReview.split(".")) + ".json");
  const note = { path: "Test.md", base: 1, name: "Test", message: "feedback" };
  tool("review_comment", { ...note, review: readerReview }, /Read-only/);
  assert.ok(tool("session_share", { id, role: "reader" }).review);
  env.DURABLE_PLANS_HOME = reviewer;
  const [prefix, fragment] = url.split("#");
  const [, , roomKey, signingKey, grant] = fragment.split(".");
  const emptyGrant = Buffer.from("{}").toString("base64url");
  const decoded = JSON.parse(Buffer.from(grant, "base64url"));
  decoded.claims.pk = roomKey; // Correct length, but unrelated to the signing key.
  const mismatched = Buffer.from(JSON.stringify(decoded)).toString("base64url");
  for (const [key, capability] of [
    ["", grant], ["A".repeat(64), grant], [signingKey, emptyGrant], [signingKey, mismatched],
  ]) {
    const input = `${prefix}#v1.c.${roomKey}.${key}.${capability}`;
    const p = spawnSync(bin, ["import"], { cwd, env, input, encoding: "utf8", timeout: 10000 });
    assert.equal(p.status, 1);
    assert.ok(!p.stdout && p.stderr.trim() === "Invalid contributor key or grant.");
    assert.ok(!existsSync(join(reviewer, "links")));
  }
  const reader = privateFile(join(home, "links", ...readerReview.split(".")) + ".json");
  const importedReader = run(["import"], reader.url);
  assert.equal(tool("review_read", { review: importedReader }).title, input.title);
  tool("review_comment", { ...note, review: importedReader }, /Read-only/);
  const review = run(["import"], url);
  assert.equal(tool("review_read", { review }).title, input.title);
  tool("review_comment", { ...note, review });
  env.DURABLE_PLANS_HOME = home;
  assert.ok(tool("session_read", { id }).events.some(e => e.message === note.message));
  tool("session_revoke", { id, grantId: contributorGrantId });
  tool("review_comment", { ...note, review: contributorReview }, /revoked/);
  assert.ok(tool("session_delete", { id }).deleted);
  assert.ok(!existsSync(room) && !existsSync(join(home, "links", id)));
  console.log("Installed tarball: stdio, setup, redaction, file modes, encrypted sharing, feedback, revocation and deletion passed.");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
