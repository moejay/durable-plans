import { validReport } from "./cloud-do.js";
import { accountReady, boundedText, headers, principal, cloudCalls, encryptedRoute, fixedFont, reject } from "./encrypted-routes.js";
export { EncryptedRoom, CloudControl } from "./cloud-do.js";

function validQuery(url) {
  if (!url.href.includes("?")) return true;
  if (!/^\/e\/[0-9a-f-]{36}\/(view|check|wait)$/.test(url.pathname)) return false;
  const seen = new Set();
  for (const [key, value] of url.searchParams) {
    if (seen.has(key) || !["after", "version", "seconds"].includes(key) ||
        !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return false;
    seen.add(key);
  }
  return seen.size > 0;
}

// This endpoint never looks up the room. Only the edge-supplied IP enters the
// domain-separated HMAC; neither the IP nor the request body crosses the RPC.
async function report(req, env, ctx) {
  const ip = req.headers.get("CF-Connecting-IP");
  if (!accountReady(env.ACCOUNT_HASH_SECRET) || !ip || !/^[0-9a-fA-F:.]{2,45}$/.test(ip))
    return reject(503, "Unavailable");
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get("Content-Type") ?? "") ||
      req.headers.has("Content-Encoding")) return reject(415, "Expected JSON");
  let body;
  try {
    const text = await boundedText(req, 128);
    body = JSON.parse(text);
    // Both legal values are colon-free. Reject duplicate keys before projecting.
    if (text.split(":").length !== 3 || Object.keys(body).length !== 2 || !validReport(body))
      return reject(400, "Invalid report");
  } catch (error) {
    return reject(error instanceof RangeError ? 413 : 400, "Invalid report");
  }
  try {
    const { accountHash: source } = await principal(env.ACCOUNT_HASH_SECRET, "hosted-report:v1", ip);
    const result = await cloudCalls(env, ctx).controlCall("hostedReport", {
      room: body.room, reason: body.reason, source,
    });
    if (result.status !== 200) return reject(503, "Unavailable");
    return Response.json({ received: true }, { status: 202, headers });
  } catch {
    return reject(503, "Unavailable");
  }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    // Compare the complete serialized HTTPS origin, never forwarded headers.
    if (url.protocol !== "https:" || url.origin !== env.CANONICAL_ORIGIN)
      return reject(403, "Forbidden");
    const origin = req.headers.get("Origin");
    const font = fixedFont(req, url, origin);
    if (font) return font;
    if (origin !== null && origin !== url.origin) return reject(403, "Forbidden");
    if (!validQuery(url) || (req.headers.has("Upgrade") && !url.pathname.endsWith("/live")))
      return reject(404, "Not found");

    if (url.pathname === "/api/report" && req.method === "POST" && env.HOSTED_REPORTS === "enabled")
      return report(req, env, ctx);

    // No local Worker fallback: private sessions, MCP and admin stay unreachable.
    return (await encryptedRoute(req, env, ctx, url, cloudCalls(env, ctx))) ?? reject(404, "Not found");
  },
};
