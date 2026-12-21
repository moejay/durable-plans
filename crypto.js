// Shared Web Crypto E2EE + Ed25519 capability module (Node 22+, workerd, Browser). Zero dependencies.
const enc = new TextEncoder();
const dec = new TextDecoder();

export const ROLE_ACTIONS = Object.freeze({
  reader: [],
  contributor: ["comment", "vote", "presence"],
  author: ["revise", "comment", "vote", "presence", "close", "delete", "revoke"],
});

export function b64u(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function unb64u(str) {
  if (typeof str !== "string" || !/^[A-Za-z0-9_-]+$/.test(str)) throw Error("Invalid base64url");
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function canon(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canon).join(",") + "]";
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canon(value[k])).join(",") + "}";
}

export async function sha256B64(input) {
  const bytes = typeof input === "string" ? enc.encode(input) : input;
  return b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export function genRoomKey() {
  return crypto.getRandomValues(new Uint8Array(32));
}

export async function deriveRoomKeys(roomKeyBytes) {
  const raw = roomKeyBytes instanceof Uint8Array ? roomKeyBytes : unb64u(roomKeyBytes);
  if (raw.length !== 32) throw Error("Expected 32-byte room key");
  const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey", "deriveBits"]);
  const salt = new Uint8Array(32);
  const [contentKey, presenceKey, readBits] = await Promise.all([
    crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: enc.encode("dp-content-v1") },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ),
    crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: enc.encode("dp-presence-v1") },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ),
    crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info: enc.encode("dp-read-v1") },
      base,
      256,
    ),
  ]);
  const readToken = b64u(new Uint8Array(readBits));
  const readTokenHash = await sha256B64(readToken);
  return { contentKey, presenceKey, readToken, readTokenHash };
}

export async function genIdentity() {
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const [pkRaw, skPkcs8] = await Promise.all([
    crypto.subtle.exportKey("raw", pair.publicKey),
    crypto.subtle.exportKey("pkcs8", pair.privateKey),
  ]);
  return {
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    pkB64: b64u(new Uint8Array(pkRaw)),
    skB64: b64u(new Uint8Array(skPkcs8)),
  };
}

export async function importPrivateKey(skB64) {
  return crypto.subtle.importKey("pkcs8", unb64u(skB64), "Ed25519", false, ["sign"]);
}

export async function importPublicKey(pkB64) {
  return crypto.subtle.importKey("raw", unb64u(pkB64), "Ed25519", false, ["verify"]);
}

export async function signObj(privateKey, obj) {
  const sig = await crypto.subtle.sign("Ed25519", privateKey, enc.encode(canon(obj)));
  return b64u(new Uint8Array(sig));
}

export async function verifyObj(pkB64, obj, sigB64) {
  try {
    const pub = await importPublicKey(pkB64);
    return await crypto.subtle.verify("Ed25519", pub, unb64u(sigB64), enc.encode(canon(obj)));
  } catch {
    return false;
  }
}

export async function mintGrant(authorPrivateKey, { room, role, pk, epoch = 1, id = crypto.randomUUID() }) {
  if (!["contributor", "reader"].includes(role)) throw Error("Invalid grant role");
  const claims = { room, id, role, pk, epoch };
  const sig = await signObj(authorPrivateKey, claims);
  return { claims, sig };
}

export async function encryptEnvelope(contentKey, signerPrivateKey, grant, headerFields, payload) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header = {
    room: headerFields.room,
    epoch: headerFields.epoch ?? 1,
    action: headerFields.action,
    base: headerFields.base ?? 0,
    grantId: grant ? grant.claims.id : "author",
    targetGrantId: headerFields.targetGrantId,
    msgId: headerFields.msgId ?? crypto.randomUUID(),
    iv: b64u(iv),
    at: headerFields.at ?? Date.now(),
  };
  const aad = enc.encode(canon(header));
  const plain = enc.encode(JSON.stringify(payload ?? {}));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, contentKey, plain);
  const ciphertext = b64u(new Uint8Array(ct));
  const sig = await signObj(signerPrivateKey, { header, ciphertext });
  return grant ? { header, ciphertext, sig, grant } : { header, ciphertext, sig };
}

export async function verifyEnvelope(pkAuthorB64, envelope, expectedRoom, revokedSet = new Set()) {
  if (!envelope || typeof envelope !== "object") throw Error("Invalid envelope");
  const { header, ciphertext, sig, grant } = envelope;
  if (!header || typeof header !== "object" || typeof ciphertext !== "string" || typeof sig !== "string") {
    throw Error("Malformed envelope");
  }
  if (header.room !== expectedRoom) throw Error("Room mismatch");
  if (typeof header.msgId !== "string" || header.msgId.length < 8) throw Error("Invalid message ID");
  let role = "author";
  let signerPk = pkAuthorB64;
  let grantId = "author";
  if (grant) {
    const c = grant.claims;
    if (!c || c.room !== expectedRoom || typeof c.id !== "string" || typeof c.pk !== "string") {
      throw Error("Invalid capability grant");
    }
    if (header.grantId !== c.id) throw Error("Grant ID mismatch");
    if (revokedSet.has(c.id)) throw Error("Access link was revoked");
    const validGrant = await verifyObj(pkAuthorB64, c, grant.sig);
    if (!validGrant) throw Error("Invalid grant signature");
    role = c.role;
    signerPk = c.pk;
    grantId = c.id;
  } else if (header.grantId !== "author") {
    throw Error("Missing capability grant");
  }
  const allowed = ROLE_ACTIONS[role];
  if (!allowed || !allowed.includes(header.action)) {
    throw Error(`Role '${role}' cannot perform '${header.action}'`);
  }
  const validSig = await verifyObj(signerPk, { header, ciphertext }, sig);
  if (!validSig) throw Error("Invalid envelope signature");
  return { role, grantId };
}

export async function decryptEnvelope(contentKey, envelope) {
  const { header, ciphertext } = envelope;
  const iv = unb64u(header.iv);
  const aad = enc.encode(canon(header));
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    contentKey,
    unb64u(ciphertext),
  );
  return JSON.parse(dec.decode(plain));
}

export async function encryptPresence(presenceKey, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    presenceKey,
    enc.encode(JSON.stringify(obj)),
  );
  return { iv: b64u(iv), ct: b64u(new Uint8Array(ct)) };
}

export async function decryptPresence(presenceKey, { iv, ct }) {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64u(iv) },
    presenceKey,
    unb64u(ct),
  );
  return JSON.parse(dec.decode(plain));
}

export function encodeLink(origin, roomId, { role, roomKey, skB64, grant }) {
  const rk = typeof roomKey === "string" ? roomKey : b64u(roomKey);
  if (role === "reader") return `${origin}/e/${roomId}#v1.r.${rk}`;
  if (role === "contributor") {
    const g = b64u(enc.encode(JSON.stringify(grant)));
    return `${origin}/e/${roomId}#v1.c.${rk}.${skB64}.${g}`;
  }
  if (role === "author") return `${origin}/e/${roomId}#v1.a.${rk}.${skB64}`;
  throw Error("Unknown role");
}

export function parseLink(input) {
  let roomId = null;
  let hash = "";
  if (input.startsWith("#")) {
    hash = input.slice(1);
  } else {
    const u = new URL(input);
    const m = /^\/e\/([0-9a-f-]{36})$/.exec(u.pathname);
    if (!m) throw Error("Not an encrypted review link");
    roomId = m[1];
    hash = u.hash.replace(/^#/, "");
  }
  const parts = hash.split(".");
  if (parts[0] !== "v1") throw Error("Missing or unsupported encryption key in link fragment");
  const code = parts[1];
  const roomKey = parts[2];
  if (!roomKey) throw Error("Missing room key");
  if (code === "r" && parts.length === 3) {
    return { roomId, version: "v1", role: "reader", roomKey };
  }
  if (code === "c" && parts.length === 5) {
    const grant = JSON.parse(dec.decode(unb64u(parts[4])));
    return { roomId, version: "v1", role: "contributor", roomKey, skB64: parts[3], grant };
  }
  if (code === "a" && parts.length === 4) {
    return { roomId, version: "v1", role: "author", roomKey, skB64: parts[3] };
  }
  throw Error("Malformed link fragment");
}
