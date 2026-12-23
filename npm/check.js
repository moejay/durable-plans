// Run from the repository root after npm run build. Uses only offline providers.
import { startServer } from "../fixtures/e2ee-server.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";

const cwd = mkdtempSync(join(import.meta.dirname, "test install-"));
let server;
const home = join(cwd, "author");
const reviewer = join(cwd, "reviewer");
const bin = join(cwd, "node_modules/.bin/durable-plans-mcp");
const childEnv = () => ({ PATH: process.env.PATH, HOME: cwd, DURABLE_PLANS_HOME: home, DURABLE_PLANS_ORIGIN: server.origin });
function run(args, input, status = 0, overrides = {}) {
  const p = spawnSync(bin, args, { cwd, env: { ...childEnv(), ...overrides }, input, encoding: "utf8", timeout: 10000 });
  assert.ok(!/dp_live_|#v1\.|roomKey|skAuthor|ciphertext|SyntaxError|\n +at /.test(p.stdout + p.stderr));
  assert.equal(p.status, status);
  return p.stdout.trim();
}
function rpc(method, params, overrides) {
  return JSON.parse(run([], JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n", 0, overrides)).result;
}
function tool(name, args, error, overrides) {
  const result = rpc("tools/call", { name, arguments: args }, overrides);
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
  server = await startServer(cwd);
  const { origin } = server;
  assert.equal(rpc("initialize").serverInfo.version, pack.version);
  assert.equal(rpc("tools/list").tools.length, 12);
  assert.equal(JSON.parse(run([], "{dp_live_invalid\n")).error.code, -32700);
  run(["login"], "dp_live_invalid", 1);
  const input = { title: "Test", documents: [{ path: "Test.md", content: "hello" }] };
  const missing = rpc("tools/call", { name: "session_create", arguments: input });
  assert.ok(missing.isError && missing.content[0].text ===
    "No Durable Pair API key configured. Set DURABLE_PLANS_KEY or save service.json.");
  const issued = await fetch(origin + "/api/keys", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ githubToken: "gho_fixture" }),
  });
  assert.equal(issued.status, 200);
  const { key } = await issued.json();
  assert.ok(key?.startsWith("dp_live_"));
  // Fail before any transport can start, even with a valid injected key.
  const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "session_create", arguments: input } }) + "\n";
  const guard = "data:text/javascript," + encodeURIComponent(
    "globalThis.fetch = globalThis.WebSocket = function () { process.exit(99); };"
  );
  const pin = ["--approved-origin", origin];
  for (const [args, inherited] of [
    [[], origin],
    [pin, origin.replace("http:", "https:")],
    [pin, origin.replace("127.0.0.1", "localhost")],
    [pin, origin.endsWith(":8788") ? "http://127.0.0.1:8787" : "http://127.0.0.1:8788"],
  ]) {
    const p = spawnSync(process.execPath, ["--import", guard, bin, ...args], {
      cwd, input: request, encoding: "utf8", timeout: 10000,
      env: { ...childEnv(), DURABLE_PLANS_KEY: key, DURABLE_PLANS_ORIGIN: inherited },
    });
    assert.equal(p.status, 1);
    assert.ok(!p.stdout && p.stderr.startsWith("Origin not approved.") && !p.stderr.includes(key));
  }
  const created = JSON.parse(run(pin, request, 0, { DURABLE_PLANS_KEY: key })).result;
  assert.ok(created.isError === false);
  assert.ok(!run(["login"], key));
  assert.ok(privateFile(join(home, "service.json")).key === key);
  const { id, readerReview, contributorReview, contributorGrantId } = tool("session_create", input);
  const room = join(home, "rooms", id + ".json");
  assert.ok(privateFile(room).roomKey);
  const { url } = privateFile(join(home, "links", ...contributorReview.split(".")) + ".json");
  const note = { path: "Test.md", base: 1, name: "Test", message: "feedback" };
  tool("review_comment", { ...note, review: readerReview }, /Read-only/);
  assert.ok(tool("session_share", { id, role: "reader" }).review);
  const reviewerEnv = { DURABLE_PLANS_HOME: reviewer };
  const review = (name, args, error) => tool(name, args, error, reviewerEnv);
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
    const p = spawnSync(bin, ["import"], { cwd, env: { ...childEnv(), ...reviewerEnv }, input, encoding: "utf8", timeout: 10000 });
    assert.equal(p.status, 1);
    assert.ok(!p.stdout && p.stderr.trim() === "Invalid contributor key or grant.");
    assert.ok(!existsSync(join(reviewer, "links")));
  }
  const reader = privateFile(join(home, "links", ...readerReview.split(".")) + ".json");
  const importedReader = run(["import"], reader.url, 0, reviewerEnv);
  assert.equal(review("review_read", { review: importedReader }).title, input.title);
  review("review_comment", { ...note, review: importedReader }, /Read-only/);
  const importedContributor = run(["import"], url, 0, reviewerEnv);
  assert.equal(review("review_read", { review: importedContributor }).title, input.title);
  review("review_comment", { ...note, review: importedContributor });
  assert.ok(tool("session_read", { id }).events.some(e => e.message === note.message));
  const revoked = tool("session_revoke", { id, grantId: contributorGrantId });
  assert.deepEqual(revoked.revoked, [contributorGrantId]);
  assert.ok(Number.isInteger(revoked.cursor));
  review("review_comment", { ...note, review: importedContributor }, /^HTTP 400: Request failed\.$/);
  assert.equal(tool("session_read", { id }).cursor, revoked.cursor);
  assert.ok(tool("session_delete", { id }).deleted);
  assert.ok(!existsSync(room) && !existsSync(join(home, "links", id)));
  console.log("Installed tarball: stdio, setup, redaction, file modes, encrypted sharing, feedback, revocation and deletion passed.");
} finally {
  await server?.close();
  rmSync(cwd, { recursive: true, force: true });
}