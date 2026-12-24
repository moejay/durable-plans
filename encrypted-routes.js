import { data } from "./dist/generated.js";
import { b64u } from "./crypto.js";
import manrope from "./offset/Manrope-latin.woff2";

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
const reject = (status, error) => Response.json({ error }, { headers, status });

export async function boundedText(req, max) {
  if (!req.body || Number(req.headers.get("Content-Length")) > max) throw new RangeError();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  for await (const chunk of req.body) {
    max -= chunk.byteLength;
    if (max < 0) throw new RangeError();
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

async function boundedJSON(req, max) {
  return JSON.parse(await boundedText(req, max));
}

// Use a dedicated stable secret, independent of provider/admin credential rotation.
async function principal(secret, tier, subject) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const accountHash = b64u(await crypto.subtle.sign("HMAC", key, enc.encode(`${tier}:${subject}`)));
  return { tier, accountHash };
}

function accountReady(secret) {
  return typeof secret === "string" && secret.trim().length >= 32;
}

function turnstileReady(env) {
  return accountReady(env.ACCOUNT_HASH_SECRET) &&
    [env.CF_TURNSTILE_SITE_KEY, env.CF_TURNSTILE_SECRET].every(
      value => typeof value === "string" && value.trim().length > 0);
}

async function issueKey(req, env, controlCall) {
  const unavailable = () => reject(503, "Verification unavailable");
  const denied = () => reject(403, "Verification failed");
  const secret = env.ACCOUNT_HASH_SECRET;
  if (!accountReady(secret)) return unavailable();
  const body = await boundedJSON(req, 4096).catch(() => null);
  if (!body || Object.keys(body).length !== 1) return denied();
  try {
    let owner;
    const options = { method: "POST", redirect: "error", signal: AbortSignal.timeout(8000) };
    if (typeof body.githubToken === "string" && body.githubToken.startsWith("gho_")) {
      // Check against our OAuth App, not /user (which accepts unrelated apps and PATs).
      const id = env.GITHUB_CLIENT_ID;
      if (![id, env.GITHUB_CLIENT_SECRET].every(value => typeof value === "string" && value.trim())) return unavailable();
      const response = await fetch(`https://api.github.com/applications/${encodeURIComponent(id)}/token`, {
        ...options,
        headers: {
          Authorization: "Basic " + btoa(`${id}:${env.GITHUB_CLIENT_SECRET}`),
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "User-Agent": "Durable-Plans",
        },
        body: JSON.stringify({ access_token: body.githubToken }),
      });
      if (!response.ok) return denied();
      const { app, user } = await response.json();
      if (app?.client_id !== id || !Number.isSafeInteger(user?.id) || user.id <= 0) return denied();
      owner = await principal(secret, "github", user.id);
    } else {
      const ip = req.headers.get("CF-Connecting-IP");
      if (!turnstileReady(env) || !ip) return unavailable();
      const token = body.botToken;
      if (typeof token !== "string" || !token || token.length > 2048) return denied();
      const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        ...options,
        body: new URLSearchParams({ secret: env.CF_TURNSTILE_SECRET, response: token, remoteip: ip }),
      });
      if (!response.ok) return denied();
      const result = await response.json();
      if (result.success !== true || result.hostname !== new URL(req.url).hostname) return denied();
      owner = await principal(secret, "anonymous", ip);
    }
    const r = await controlCall("issueKey", owner);
    return Response.json(r.body, { headers, status: r.status });
  } catch {
    return unavailable();
  }
}

export { headers, reject, boundedJSON, accountReady, principal };

export function fixedFont(req, url, origin) {
  // The opaque sandbox can read only these public bytes. URL.search loses a bare '?'.
  if (req.method === "GET" && req.url === url.origin + "/Manrope-latin.woff2" &&
      !req.headers.has("Upgrade") && (origin === null || origin === url.origin || origin === "null"))
    return new Response(manrope, {headers:{...headers,'Content-Type':'font/woff2','Access-Control-Allow-Origin':'*'}});
}

export function cloudCalls(env, ctx) {
  const roomCall = (id, op, args) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("Invalid room");
    return (env.ROOMS ?? ctx.exports.EncryptedRoom).getByName(id).run(op, args);
  };
  const controlCall = (op, args) =>
    (env.CONTROL ?? ctx.exports.CloudControl).getByName("global").run(op, args);
  return { roomCall, controlCall };
}

// Both entrypoints enforce their own host and origin policy before dispatch.
export async function encryptedRoute(req, env, ctx, url, { roomCall, controlCall }) {
  const bearerKey = () => {
    const auth = req.headers.get("Authorization") || "";
    return auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  };
  if (url.pathname === "/api/challenge" && req.method === "GET") {
    if (!turnstileReady(env))
      return reject(503, "Verification unavailable");
    return Response.json({ mode: "turnstile", siteKey: env.CF_TURNSTILE_SITE_KEY }, { headers });
  }
  if (url.pathname === "/api/keys" && req.method === "POST") return issueKey(req, env, controlCall);
  const ematch = url.pathname.match(/^\/e\/([0-9a-f-]{36})(?:\/(create|view|check|wait|envelope|live))?$/);
  if (ematch) {
    const [, eid, eop] = ematch;
    if (eop === "live") {
      if (req.method !== "GET" || req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
        return new Response(null, { status: 403 });
      return (env.ROOMS ?? ctx.exports.EncryptedRoom).getByName(eid).fetch(req);
    }
    if (!eop) {
      if (req.method !== "GET") return new Response(null, { status: 405 });
      return new Response(data.page, {
        headers: {
          ...headers,
          "Content-Type": "text/html;charset=utf-8",
          "Content-Security-Policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-src http: https: about:; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        },
      });
    }
    const isPost = eop === "create" || eop === "envelope";
    if (req.method !== (isPost ? "POST" : "GET")) return new Response(null, { status: 405 });
    const apiKey = bearerKey();
    let owner;
    if (eop === "create" || apiKey) {
      const authCheck = await controlCall("checkKey", { key: apiKey, create: eop === "create" });
      if (authCheck.status !== 200) return Response.json(authCheck.body, { headers, status: authCheck.status });
      owner = authCheck.body;
    }
    try {
      const readToken = req.headers.get("X-Read-Token") || "";
      const body = isPost ? await boundedJSON(req, 2 * 1024 * 1024 + 4096) : null;
      const args = isPost
        ? { envelope: body.envelope, pkAuthor: body.pkAuthor, readTokenHash: body.readTokenHash, owner, room: eid, readToken }
        : {
            readToken,
            version: url.searchParams.has("version") ? Number(url.searchParams.get("version")) : undefined,
            after: url.searchParams.has("after") ? Number(url.searchParams.get("after")) : undefined,
            seconds: url.searchParams.has("seconds") ? Number(url.searchParams.get("seconds")) : undefined,
          };
      const r = await roomCall(eid, eop, args);
      return Response.json(r.body, { headers, status: r.status });
    } catch (e) {
      if (e instanceof RangeError) return reject(413, "Request too large");
      return reject(400, "Could not process request");
    }
  }
  return null;
}
