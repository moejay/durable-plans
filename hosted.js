import { cloudCalls, encryptedRoute, fixedFont, reject } from "./encrypted-routes.js";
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

    // No local Worker fallback: private sessions, MCP, reports and admin stay unreachable.
    return (await encryptedRoute(req, env, ctx, url, cloudCalls(env, ctx))) ?? reject(404, "Not found");
  },
};
