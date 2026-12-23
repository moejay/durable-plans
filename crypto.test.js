import test from "node:test";
import assert from "node:assert/strict";
import { createHash, hkdfSync } from "node:crypto";
import {
  genIdentity, genRoomKey, deriveRoomKeys, mintGrant, encryptEnvelope, decryptEnvelope,
  verifyEnvelope, openView, encodeLink, parseLink, signObj,
} from "./crypto.js";

const room = crypto.randomUUID();
const key = genRoomKey();
const { contentKey, presenceKey, readToken, readTokenHash } = await deriveRoomKeys(key);
const author = await genIdentity();
const user = await genIdentity();
const pkAuthor = author.pkB64;
const grant = await mintGrant(author.privateKey, { room, role: "contributor", pk: user.pkB64 });
const link = parseLink(encodeLink("https://example.invalid", room, {
  role: "contributor", roomKey: key, grant, skB64: user.skB64,
}));
const snapshot = await encryptEnvelope(contentKey, author.privateKey, null,
  { room, action: "revise" }, { kind: "created", title: "First" });
const comment = await encryptEnvelope(contentKey, user.privateKey, grant,
  { room, action: "comment", base: 1 }, { kind: "comment", message: "OK", revision: 77, id: 99 });
const event = { ...comment, cursor: 2, revision: 1 };
const raw = { room, pkAuthor, snapshot, version: 1, revision: 1,
  events: [{ ...snapshot, cursor: 1, revision: 1 }, event] };
const read = (changes, options) => openView(contentKey, { ...raw, ...changes }, room, options);

test("read token and hash match independent Node HKDF and UTF-8 hash", async () => {
  const bits = hkdfSync("sha256", key, Buffer.alloc(32), "dp-read-v1", 32);
  assert.equal(readToken, Buffer.from(bits).toString("base64url"));
  assert.equal(readTokenHash, createHash("sha256").update(readToken).digest("base64url"));
  assert.equal((await deriveRoomKeys(link.roomKey)).readToken, readToken);
  await assert.rejects(deriveRoomKeys(key.slice(1)), /32-byte/);
  await assert.rejects(decryptEnvelope(presenceKey, snapshot), { name: "OperationError" });
});

test("signed header and GCM AAD independently bind metadata", async () => {
  const changed = { ...comment, header: { ...comment.header, base: 2 } };
  await assert.rejects(verifyEnvelope(pkAuthor, changed, room), /envelope signature/);
  await assert.rejects(decryptEnvelope(contentKey, changed), { name: "OperationError" });
  await assert.rejects(verifyEnvelope(pkAuthor, { ...comment, ciphertext: snapshot.ciphertext }, room), /envelope signature/);
});

test("revocation denies writes but preserves verified history and wait results", async () => {
  const revoked = [grant.claims.id];
  await assert.rejects(verifyEnvelope(pkAuthor, comment, room, new Set(revoked)), /revoked/);
  const { snap, events } = await read({ revoked }, { link });
  assert.equal(snap.title, "First");
  assert.equal(events[1].message, "OK");
  assert.equal(events[1].id, 2);
  assert.equal(events[1].revision, 1);
  assert.equal((await read({ snapshot: undefined }, { wait: true, pkAuthor })).snap, null);
  await assert.rejects(read({ snapshot: undefined }), /Invalid envelope/);
});

test("check expected room, local author pin and contributor fragment", async () => {
  await assert.rejects(read({ room: crypto.randomUUID() }), /Room mismatch/);
  await assert.rejects(read({}, { pkAuthor: user.pkB64 }), /Author key/);
  await assert.rejects(read({}, { pkAuthor: undefined }), /Author key/);
  await assert.rejects(read({}, { link: { ...link, grant: { ...grant, sig: snapshot.sig } } }), /grant signature/);
});

test("snapshot must be the requested author revision", async () => {
  await assert.rejects(read({ snapshot: comment }), /revision snapshot/);
  await assert.rejects(read({ snapshot: { ...snapshot, sig: comment.sig } }), /envelope signature/);
  await assert.rejects(read({ version: 2, revision: 2 }), /revision snapshot/);
  await assert.rejects(read({ revision: 2 }), /snapshot version/);
  assert.equal((await read({ revision: 2 }, { version: 1 })).snap.title, "First");
});

test("event signatures, signed revision and page-local replay checks apply to waits too", async () => {
  await assert.rejects(read({ events: [{ ...event, sig: snapshot.sig }] }, { wait: true }), /envelope signature/);
  await assert.rejects(read({ events: [{ ...event, revision: 2 }] }), /revision mismatch/);
  await assert.rejects(read({ events: [event, { ...event, cursor: 3 }] }), /Replayed/);
});

test("only valid v1 grants authorize their allowed actions", async () => {
  for (const [changes, error] of [[{ role: "author" }, /Invalid capability/], [{ epoch: 2 }, /Invalid capability/],
    [{ role: "reader" }, /cannot perform/], [{ id: crypto.randomUUID() }, /Grant ID mismatch/]]) {
    const claims = { ...grant.claims, ...changes };
    const other = { claims, sig: await signObj(author.privateKey, claims) };
    await assert.rejects(verifyEnvelope(pkAuthor, { ...comment, grant: other }, room), error);
  }
  const future = await encryptEnvelope(contentKey, user.privateKey, grant, { room, action: "comment", epoch: 2 }, {});
  await assert.rejects(verifyEnvelope(pkAuthor, future, room), /epoch/);
});

test("a signed comment cannot render as a vote", async () => {
  const wrongKind = await encryptEnvelope(contentKey, user.privateKey, grant,
    { room, action: "comment", base: 1 }, { kind: "approve", participant: "someone" });
  const { events } = await read({ events: [{ ...wrongKind, revision: 1, cursor: 2 }] });
  assert.equal(events[0].kind, "comment");
  assert.equal(events[0].participant, undefined);
});
