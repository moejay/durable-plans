import { createPrivateKey, createPublicKey } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { parseLink } from "./crypto.js";

export class UserError extends Error {}
export function message(error) {
  return error instanceof UserError ? error.message : "Operation failed. Check the input, local key files and service connection.";
}

const local = "http://127.0.0.1:8787";
export function origin() {
  const input = process.env.DURABLE_PLANS_ORIGIN || local;
  if (!URL.canParse(input)) throw new UserError("Invalid DURABLE_PLANS_ORIGIN. Use a trusted service origin.");
  const url = new URL(input);
  if (url.href !== url.origin + "/" || !(url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))) {
    throw new UserError("Set DURABLE_PLANS_ORIGIN to a trusted HTTPS origin or HTTP loopback origin.");
  }
  return url.origin;
}

const home = process.env.DURABLE_PLANS_HOME || join(homedir(), ".config", "durable-plans");
const service = join(home, "service.json");
function file(dir, id) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new UserError("Expected a local ID, not a link.");
  return join(home, dir, id + ".json");
}

function save(path, record) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + "." + crypto.randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify({ ...record, origin: origin() }), { mode: 0o600, flag: "wx" });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function load(path, hint) {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || (process.platform !== "win32" && (stat.mode & 0o077))) {
      throw new UserError("Expected a private regular file (chmod 600) in the Durable Pair store.");
    }
    const data = JSON.parse(readFileSync(path, "utf8"));
    if ((data.origin ?? local) !== origin()) throw new UserError("Origin mismatch. Check DURABLE_PLANS_ORIGIN and DURABLE_PLANS_HOME.");
    return data;
  } catch (e) {
    if (e instanceof UserError) throw e;
    if (path === service && e.code === "ENOENT")
      throw new UserError("No Durable Pair API key configured. Set DURABLE_PLANS_KEY or save service.json.");
    throw new UserError(hint);
  }
}

const loginHint = "Missing or invalid service key. Run durable-plans-mcp login with a key on stdin.";
function validateKey(key) {
  if (typeof key !== "string" || !/^dp_live_[A-Za-z0-9_-]{32}$/.test(key)) throw new UserError(loginHint);
  return key;
}
export function getApiKey() {
  return validateKey(process.env.DURABLE_PLANS_KEY?.trim() || load(service, loginHint).key);
}
export function saveRoom(record) { save(file("rooms", record.room), record); }
export function loadRoom(id) { return load(file("rooms", id), "No usable local author key for this room."); }
export function deleteLocalRoom(id) {
  rmSync(file("rooms", id), { force: true });
  rmSync(join(home, "links", id), { recursive: true, force: true });
}

export function saveLink(url) {
  const { roomId } = parseLink(url);
  const id = crypto.randomUUID();
  save(file(join("links", roomId), id), { url });
  return `${roomId}.${id}`;
}
export function loadLink(review) {
  if (typeof review !== "string" || !/^[0-9a-f-]{36}\.[0-9a-f-]{36}$/.test(review)) {
    throw new UserError("Use a local review ID from durable-plans-mcp import, not a link.");
  }
  const [room, id] = review.split(".");
  return parseLink(load(file(join("links", room), id), "Unknown review ID. Run durable-plans-mcp import first.").url);
}

// Offline consistency only: the room's author key is needed to authenticate the grant.
function validContributor({ roomId, skB64, grant }) {
  const claims = grant?.claims;
  if (claims?.room !== roomId || claims.role !== "contributor" ||
      typeof claims.id !== "string" || !claims.id.trim() ||
      !Number.isSafeInteger(claims.epoch) || claims.epoch < 1 ||
      typeof grant.sig !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(grant.sig) ||
      Buffer.from(grant.sig, "base64url").toString("base64url") !== grant.sig ||
      !/^[A-Za-z0-9_-]{64}$/.test(skB64)) return false;
  try {
    const key = createPrivateKey({ key: Buffer.from(skB64, "base64url"), format: "der", type: "pkcs8" });
    return key.asymmetricKeyType === "ed25519" && createPublicKey(key).export({ format: "jwk" }).x === claims.pk;
  } catch {
    return false;
  }
}

export function setup(command) {
  if (process.stdin.isTTY) throw new UserError("Pipe a secret from a password manager or redirect a private file on stdin; do not type it here.");
  const input = readFileSync(0, "utf8").trim();
  if (command === "login") {
    save(service, { key: validateKey(input) });
    console.error("Saved service key locally (not verified online).");
    return;
  }
  let parsed;
  try { parsed = parseLink(input); } catch { throw new UserError("Invalid encrypted review link."); }
  if (!parsed.roomId || new URL(input).origin !== origin() || !["reader", "contributor"].includes(parsed.role) ||
      !/^[A-Za-z0-9_-]{43}$/.test(parsed.roomKey)) {
    throw new UserError("Expected a reader or contributor link for the configured origin.");
  }
  if (parsed.role === "contributor" && !validContributor(parsed)) {
    throw new UserError("Invalid contributor key or grant.");
  }
  console.log(saveLink(input));
}
