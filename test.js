import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { rpc, tool } from "./client.js";
const local = "http://127.0.0.1:8787";
const documents = [
  { path: "A.md", content: "Version one" },
  { path: "B.txt", content: "Second" },
];
const create = () => tool("create", { title: "Integration test", documents });
const post = (url, body, origin = local) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });
test("MCP discovery and skill files match their manifest", async () => {
  const d = await rpc("server/discover");
  assert.ok(d.capabilities.extensions["io.modelcontextprotocol/skills"]);
  const [s] = (await rpc("skills/list")).skills;
  assert.deepEqual((await rpc("skills/get", { uri: s.uri })).skill, s);
  assert.equal(s.resources.length, 3);
  for (const f of s.resources) {
    const {
      contents: [{ text }],
    } = await rpc("resources/read", { uri: f.uri });
    assert.equal(Buffer.byteLength(text), f.size);
    assert.equal("sha256:" + createHash("sha256").update(text).digest("hex"), f.digest);
  }
  assert.equal((await rpc("tools/list")).tools.length, 9);
});
test("legacy initialization and local-only checks", async () => {
  const query = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25" },
  };
  assert.equal(
    (await (await post(local + "/mcp", query)).json()).result.protocolVersion,
    "2025-11-25",
  );
  assert.equal((await post(local + "/mcp", query, "https://other.example")).status, 403);
  assert.equal((await post(local + "/mcp", query, "null")).status, 403);
});
test("wait, threaded edit, stale revision, recovery, isolation and close", async () => {
  const { url, id, key } = await create(),
    other = await create(),
    auth = { id, key };
  const get = async () => (await fetch(url + "/view")).json();
  assert.equal((await get()).key, undefined);
  await assert.rejects(() => tool("read", { id, key: other.key }), /key/);
  const pending = tool("wait", { ...auth, after: 1, seconds: 4 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  const feedback = { name: 'Rae', kind: "edit", path: "A.md", base: 1, message: "Fix it", quote: "Version one" };
  assert.equal((await post(url+'/feedback',{...feedback,name:'Agent'})).status,400);
  assert.ok((await post(url + "/feedback", feedback)).ok);
  const event = (await pending).events[0];
  assert.equal(event.by, 'Rae');
  const reply = await post(url+'/feedback',{...feedback,name:'Kai',kind:'reply',replyTo:event.id,message:'Agreed'});
  assert.ok(reply.ok);
  const stored = (await get()).events.at(-1);
  assert.equal(stored.by,'Kai');assert.equal(stored.replyTo,event.id);
  assert.equal(event.message, "Fix it");
  assert.equal(event.quote, "Version one");
  const change = {
    ...auth,
    base: 1,
    replyTo: event.id,
    message: "Revised",
    documents: [{ path: "A.md", content: "Version two" }],
  };
  assert.equal((await tool("respond", change)).revision, 2);
  const read = await get();
  assert.equal(read.events.at(-1).replyTo, event.id);
  assert.equal(read.documents[0].content, "Version two");
  assert.equal(read.documents[1].content, "Second");
  assert.equal((await tool("read", { ...auth, version: 1 })).documents[0].content, "Version one");
  await assert.rejects(() => tool("respond", change), /Revision changed/);
  assert.equal((await post(url + "/feedback", feedback)).status, 400);
  assert.equal((await tool("read", { id: other.id, key: other.key })).cursor, 1);
  const empty = await tool("wait", { ...auth, after: 4, seconds: 1 });
  assert.deepEqual(empty.events, []);
  await tool("close", { ...auth, message: "All set" });
  assert.equal((await get()).events.at(-1).message, "All set");
  await assert.rejects(() => tool("respond", change), /closed/);
  assert.equal((await post(url + "/feedback", { ...feedback, base: 2 })).status, 400);
});
