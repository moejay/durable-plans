// Injected only by the disposable e2ee-check bundle. Never forward a request.
const unused = new Set(["fixture-first", "fixture-second"]);
export function fetch(url, options) {
  if (options.method !== "POST" || options.redirect !== "error") throw Error("Unexpected provider request");
  if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
    const form = options.body;
    const success = form.get("secret") === "fixture-secret" && form.get("remoteip") === "192.0.2.1" &&
      unused.delete(form.get("response"));
    return Response.json({ success, hostname: "127.0.0.1" });
  }
  if (url === "https://api.github.com/applications/fixture-app/token" &&
      options.headers.Authorization === "Basic " + btoa("fixture-app:fixture-client")) {
    const token = JSON.parse(options.body).access_token;
    return Response.json({ app: { client_id: token === "gho_fixture" ? "fixture-app" : "other" }, user: { id: 42 } });
  }
  throw Error("Unexpected outbound request");
}
