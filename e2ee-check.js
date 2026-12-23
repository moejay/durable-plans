// End-to-end verification of E2EE Durable Pair on disposable workerd:
// Self-serve keys -> stdio MCP bridge -> zero-knowledge DO storage -> Chromium contributor/reader -> AI reviewer -> v2 -> revoke -> pause -> delete.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { deriveRoomKeys, parseLink } from "./crypto.js";

import { startServer } from "./fixtures/e2ee-server.js";

// npm ci && npm run build && npm install --no-save playwright-core@1.66.1
// npx playwright-core install chromium --only-shell
// node e2ee-check.js && node e2ee-check.js github
// Append --hosted after the tier to exercise the encrypted-only entrypoint.
const hosted = process.argv.includes("--hosted");
const tier = process.argv[2] ?? "anonymous";
assert.ok(["anonymous", "github"].includes(tier));
const [openDays, closedDays] = tier === "anonymous" ? [7, 2] : [30, 7];
function checkDeadline(actual, start, days) {
  const duration = days * 86_400_000;
  assert.ok(actual >= start + duration && actual <= Date.now() + duration, "wrong retention deadline");
}
let server, ORIGIN;
const tempHome = mkdtempSync(join(tmpdir(), "dp-e2ee-"));

function spawnMcp(envExtra = {}) {
  const proc = spawn("node", ["mcp-bridge.js", "--approved-origin", ORIGIN], {
    env: { PATH: process.env.PATH, HOME: tempHome, DURABLE_PLANS_ORIGIN: ORIGIN, DURABLE_PLANS_HOME: tempHome, ...envExtra },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const rl = createInterface({ input: proc.stdout });
  let nextId = 1;
  const pending = new Map();
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    const fn = pending.get(msg.id);
    if (fn) {
      pending.delete(msg.id);
      fn(msg);
    }
  });
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(Error(`MCP timeout: ${method}`)), 10_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(Error(msg.error.message));
        else resolve(msg.result);
      });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  const tool = async (name, args = {}) => {
    const res = await rpc("tools/call", { name, arguments: args });
    const text = res.content[0].text;
    if (res.isError) throw Error(text);
    return JSON.parse(text);
  };
  return { rpc, tool, close: () => proc.kill() };
}

let authorMcp, reviewerMcp, browser;
try {
  server = await startServer(tempHome, hosted);
  ORIGIN = server.origin;
  const challenge = await fetch(`${ORIGIN}/api/challenge`);
  assert.equal(challenge.status, 200);
  assert.deepEqual(await challenge.json(), { mode: "turnstile", siteKey: "fixture-site" });
  const issue = (body) => fetch(`${ORIGIN}/api/keys`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const bot = { botToken: "fixture-first" };
  assert.equal((await issue({ botToken: "invalid" })).status, 403);
  const anonymous = await issue(bot);
  assert.equal(anonymous.status, 200);
  assert.equal((await issue(bot)).status, 403); // Provider rejects reuse, not the IP quota.
  assert.equal((await issue({ botToken: "fixture-second" })).status, 429);
  assert.equal((await issue({ githubToken: "gho_other" })).status, 403);
  const github = await issue({ githubToken: "gho_fixture" });
  assert.equal(github.status, 200);
  const keys = { anonymous: await anonymous.json(), github: await github.json() };
  for (const [name, result] of Object.entries(keys)) {
    assert.equal(result.tier, name);
    assert.ok(result.key.startsWith("dp_live_"));
  }
  const keyRes = keys[tier];
  console.log(`1. Offline provider checks passed; testing ${tier} rooms`);

  // 2. Author stdio MCP creates encrypted room
  authorMcp = spawnMcp({ DURABLE_PLANS_KEY: keyRes.key });
  const init = await authorMcp.rpc("initialize", { protocolVersion: "2025-11-25" });
  assert.equal(init.serverInfo.name, "durable-plans-mcp");
  const { tools } = await authorMcp.rpc("tools/list");
  assert.equal(tools.length, 12);

  const secretTitle = "Top Secret E2EE Checkout Plan";
  const secretBody = "# Checkout\n\nNever expose **ALPHA-9942** to the server.";
  const formHtml = `<h1>Quick check</h1><button id="go" type="button">Ship it</button><script>document.getElementById('go').onclick=()=>review.submit({ship:'yes'})</script>`;
  const createStart = Date.now();
  const created = await authorMcp.tool("session_create", {
    title: secretTitle,
    documents: [
      { path: "Plan.md", content: secretBody },
      { path: "Check.html", content: formHtml },
    ],
  });
  assert(!JSON.stringify(created).includes("#v1."));
  const link = (review) => JSON.parse(readFileSync(join(tempHome, "links", ...review.split(".")) + ".json", "utf8")).url;
  const contributorUrl = link(created.contributorReview);
  const readerUrl = link(created.readerReview);
  assert.ok(contributorUrl.includes("#v1.c."));
  assert.ok(readerUrl.includes("#v1.r."));

  // Verify zero-knowledge on the server: raw ciphertext has NO plaintext strings
  const parsedReader = parseLink(readerUrl);
  const { readToken } = await deriveRoomKeys(parsedReader.roomKey);
  const rawView = await fetch(`${ORIGIN}/e/${created.id}/view`, { headers: { "X-Read-Token": readToken } });
  assert.equal(rawView.status, 200);
  const rawViewText = await rawView.text();
  assert(!rawViewText.includes("ALPHA-9942"), "Plaintext leaked in DO storage!");
  assert(!rawViewText.includes(secretTitle), "Title leaked in DO storage!");
  // Wrong read token is rejected
  const badRead = await fetch(`${ORIGIN}/e/${created.id}/view`, { headers: { "X-Read-Token": "wrong-token-000000" } });
  assert.equal(badRead.status, 403);
  console.log("2. Stdio MCP encrypted create + zero-knowledge ciphertext check passed");

  checkDeadline(created.expiresAt, createStart, openDays);

  // 3. Chromium Contributor link: decrypt, join, comment, approve, submit HTML form
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const contribPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  contribPage.setDefaultTimeout(5000);
  await contribPage.goto(contributorUrl);
  await contribPage.waitForSelector("#title");
  assert.equal(await contribPage.innerText("#title"), secretTitle);
  assert.match(await contribPage.innerText("article"), /ALPHA-9942/);
  await contribPage.fill("#displayName", "Mina");
  await contribPage.click("#joinButton");
  await contribPage.fill("#message", "Encrypted human feedback from Mina");
  await contribPage.click("#send");
  await contribPage.locator("#feed p", { hasText: "Encrypted human feedback from Mina" }).waitFor();
  await contribPage.click("#approve");
  await contribPage.waitForFunction(() => document.querySelector("#status")?.textContent?.includes("1/1"));
  // Verify ciphertext still contains none of Mina's name or comment
  const updated = await fetch(`${ORIGIN}/e/${created.id}/view`, { headers: { "X-Read-Token": readToken } });
  assert.equal(updated.status, 200);
  const rawAfterComment = await updated.text();
  assert(!rawAfterComment.includes("Mina"));
  assert(!rawAfterComment.includes("Encrypted human feedback"));
  console.log("3. Chromium contributor decrypt, encrypted comment, approval & zero-knowledge check passed");

  // 4. Chromium Reader link: decrypts everything, read-only UI, server rejects forged writes
  const readerPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  readerPage.setDefaultTimeout(5000);
  await readerPage.goto(readerUrl);
  await readerPage.waitForFunction((t) => document.querySelector("#title")?.textContent === t, secretTitle);
  await readerPage.locator("#feed p", { hasText: "Encrypted human feedback from Mina" }).waitFor();
  assert.match(await readerPage.innerText("#closed"), /Read-only encrypted link/);
  const forged = await fetch(`${ORIGIN}/e/${created.id}/envelope`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Read-Token": readToken },
    body: JSON.stringify({
      envelope: { header: { room: created.id, action: "comment", grantId: "author", msgId: "forged-12345" }, ciphertext: "AA", sig: "AA" },
    }),
  });
  assert.equal(forged.status, 400);
  await readerPage.close();
  console.log("4. Chromium reader-only decrypt + cryptographic write rejection passed");

  // 5. Second stdio MCP bridge as AI Reviewer
  reviewerMcp = spawnMcp();
  const revView = await reviewerMcp.tool("review_read", { review: created.contributorReview });
  assert.equal(revView.title, secretTitle);
  assert.equal(revView.role, "contributor");
  assert.ok(revView.events.some((e) => e.message === "Encrypted human feedback from Mina"));
  await reviewerMcp.tool("review_comment", {
    review: created.contributorReview,
    name: "ReviewBot",
    base: 1,
    path: "Plan.md",
    kind: "question",
    message: "AI reviewer encrypted question",
  });
  await assert.rejects(
    reviewerMcp.tool("review_comment", {
      review: created.readerReview,
      name: "SneakyBot",
      base: 1,
      path: "Plan.md",
      message: "Should fail",
    }),
    /Read-only/,
  );
  console.log("5. Independent AI reviewer stdio MCP decrypt, comment & reader-link block passed");

  // 6. Author reads decrypted feedback & publishes v2 -> Chromium sees Show changes
  const authorView = await authorMcp.tool("session_read", { id: created.id });
  assert.ok(authorView.events.some((e) => e.message === "AI reviewer encrypted question"));
  await authorMcp.tool("session_respond", {
    id: created.id,
    base: 1,
    message: "Published v2 with BETA-7711",
    documents: [{ path: "Plan.md", content: "# Checkout v2\n\nUpdated with **BETA-7711**." }],
  });
  await contribPage.waitForSelector("#latest", { state: "visible" });
  await contribPage.click("#latest");
  await contribPage.waitForFunction(() => document.querySelector("article")?.textContent?.includes("BETA-7711"));
  console.log("6. Author encrypted v2 publish + browser opt-in Show changes decrypt passed");

  // 7. Revoke contributor link -> further writes rejected by DO
  const revoked = await authorMcp.tool("session_revoke", { id: created.id, grantId: created.contributorGrantId });
  await assert.rejects(
    reviewerMcp.tool("review_comment", {
      review: created.contributorReview,
      name: "ReviewBot",
      base: 2,
      path: "Plan.md",
      message: "After revoke",
    }),
    // The handle-based MCP bridge sanitizes server errors.
    { message: "HTTP 400: Request failed." },
  );
  const after = await fetch(`${ORIGIN}/e/${created.id}/check`, { headers: { "X-Read-Token": readToken } });
  assert.equal(after.status, 200);
  assert.deepEqual(revoked.revoked, [created.contributorGrantId]);
  assert.ok(Number.isInteger(revoked.cursor));
  assert.equal((await after.json()).cursor, revoked.cursor);
  console.log("7. Contributor link revocation enforced by Durable Object passed");

  if (hosted) {
    const path = `/e/${created.id}`;
    for (const route of ["/", "/key", "/report", "/review.js", `/r/${created.id}`, `/r/${created.id}/view`,
                         `${path}?token=test`, `${path}/view?after=0&after=1`, "/Manrope-latin.woff2?x=1"]) {
      assert.equal((await fetch(ORIGIN + route)).status, 404);
    }
    for (const route of ["/api/admin/pause", "/api/report", "/mcp", `/r/${created.id}/feedback`]) {
      const res = await fetch(ORIGIN + route, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Admin-Secret": "fixture-admin" },
        body: JSON.stringify({ scope: "room", target: created.id, paused: true, room: created.id }),
      });
      assert.equal(res.status, 404);
    }
    for (const origin of ["null", "https://foreign.invalid"]) {
      assert.equal((await fetch(ORIGIN + path, { headers: { Origin: origin } })).status, 403);
    }
    const font = await fetch(ORIGIN + "/Manrope-latin.woff2", { headers: { Origin: "null" } });
    assert.equal(font.status, 200);
    assert.ok(readFileSync("offset/Manrope-latin.woff2").equals(Buffer.from(await font.arrayBuffer())));
    console.log("8. Hosted private route, admin/report, origin, query and font isolation passed");
  } else {
    // 8. Operator room pause & unpause + abuse report
    const pauseRes = await fetch(`${ORIGIN}/api/admin/pause`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Secret": "fixture-admin" },
      body: JSON.stringify({ scope: "room", target: created.id, paused: true }),
    });
    assert.equal(pauseRes.status, 200);
    const pausedCheck = await fetch(`${ORIGIN}/e/${created.id}/check`, { headers: { "X-Read-Token": readToken } });
    assert.equal(pausedCheck.status, 503);
    await fetch(`${ORIGIN}/api/admin/pause`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Secret": "fixture-admin" },
      body: JSON.stringify({ scope: "room", target: created.id, paused: false }),
    });
    const unpausedCheck = await fetch(`${ORIGIN}/e/${created.id}/check`, { headers: { "X-Read-Token": readToken } });
    assert.equal(unpausedCheck.status, 200);
    const rep = await (
      await fetch(`${ORIGIN}/api/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: created.id, reason: "Test abuse report" }),
      })
    ).json();
    assert.equal(rep.received, true);
    console.log("8. Operator room pause/unpause & private abuse report passed");
  }

  // 9. Tier-specific retention & permanent delete
  const closeStart = Date.now();
  const closed = await authorMcp.tool("session_close", { id: created.id, message: "All done" });
  assert.equal(closed.closed, true);
  checkDeadline(closed.expiresAt, closeStart, closedDays);
  const del = await authorMcp.tool("session_delete", { id: created.id });
  assert.equal(del.deleted, true);
  const gone = await fetch(`${ORIGIN}/e/${created.id}/check`, { headers: { "X-Read-Token": readToken } });
  assert.equal(gone.status, 404);
  console.log(`9. Author close (${closedDays}d TTL) & immediate permanent delete passed`);

  await contribPage.close();
} finally {
  authorMcp?.close();
  reviewerMcp?.close();
  await server?.close();
  await browser?.close();
  rmSync(tempHome, { recursive: true, force: true });
}
