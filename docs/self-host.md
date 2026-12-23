# Self-host a review on a private network

Start with the [local demo](../README.md#try-a-review-on-your-computer). Keep `npm start` running on the host. The demo stores **plaintext** in a local SQLite-backed Durable Object. It needs no Cloudflare account or provider credentials. Sharing it over HTTPS protects the connection, not the stored data. Do not bind `workerd` to a public interface, forward its port or put a public proxy in front of it.

## Share with another device

Run **one** gateway from the same checkout in a third terminal. Start it **after** `npm run demo`: it selects the current demo at startup. Without a demo it prints the homepage instead. A gateway also serves registered remote reviews, encrypted room routes and authenticated `/mcp`; it is not a tunnel limited to one document.

### Tailscale HTTPS (preferred)

1. Sign both devices into the same tailnet. The host needs the `tailscale` CLI and permission to run Serve. Allow the intended peer to reach TCP 8443 under your tailnet policy. Leave host loopback port 18787 free.
2. Run `npm run tailnet`. Wait for Tailscale Serve to start. Use the **HTTPS review link on port 8443** printed by the gateway, not the local CLI link. This uses Serve, not Funnel.
3. Send that link privately to the reviewer. Keep both the gateway and `npm start` running.

### Trusted LAN only (unencrypted)

Run `npm run lan -- <private-ipv4>` replacing the placeholder with the host's private IPv4 interface address. Use the printed **HTTP link on port 8788**. The gateway limits peers to the interface subnet or a narrower `/24`. Anyone observing HTTP traffic can read the demo, feedback and any bearer credentials. Avoid LAN HTTP for agent access.

### Confirm the handoff

Open the gateway link on the second device. Join and send a test comment. On the host, run `node cli.js inbox` and [reply using its event ID](../README.md#try-a-review-on-your-computer). Check that the reply appears on the second device. No agent or browser login is required for this exchange.

Stop the gateway with Ctrl+C and check that the peer can no longer reload through it. This does not delete the review. Restart the gateway to select a new demo. Restart `npm start` after source edits to rebuild the worker and UI.

## Protect credentials and review data

- Treat the gateway link as access to the review. A display name is not proof of identity. Never include secrets in a document, answer or comment.
- Keep `.session.json` and archived `.session-*.json` private: they contain author credentials. Protect `.cloudflare/` (local data) and `.share/` (gateway ownership) together. Closing a local review makes it read-only, not private. Keep sensitive files out of Git, shared folders and support bundles.
- Protect `~/.config/durable-plans/`, including `invites/` (gateway bearer configs) and the default bridge store (`service.json`, `rooms/` and `links/`). These files are not encrypted at rest. A gateway invite is not a bridge service key.
- Encrypted links include a secret after `#`. Share the full link privately only with its intended recipient. Use a reader link for read-only access. Never log review links, CLI output, request bodies, tokens or keys; avoid screenshots, terminal recording and shared clipboard history.

## Optional remote agent access

A human reviewer does not need an invite. The invite helper invokes both `tailscale status --json` and Linux `ip` route lookup even if you only need one configuration. Set `LAN_IP` to the gateway interface address if the default route selects the wrong one.

Run `node invite.js grant NAME` on the host. Send just one of the two generated JSON config files privately; both contain the same secret. For clients that support MCP Streamable HTTP with custom headers, import the corresponding `mcpServers` entry. Prefer Tailscale HTTPS. Plain LAN HTTP exposes bearer tokens and document contents to anyone able to observe that traffic. Use only on a trusted private network. Never put a token in a review, prompt, URL, repository or screenshot.

`node invite.js revoke NAME` invalidates the agent credential on both gateways and removes the local config exports. Reissuing creates a fresh identity. Existing reviewer links remain readable and open sessions still allow comments. Keys are checked on each request without restarting. `~/.config/durable-plans/keys/` stores hashes; `invites/` contains plaintext configs. The private `.share/` directory records review ownership; keep it with `.cloudflare/`.

Both gateways now serve `/mcp` to authenticated clients, the selected local demo, and unguessable `/r/…` links for reviews created over remote MCP. The internal server on 127.0.0.1:8787 remains loopback-only. A remote agent can manage only its own sessions, using both its bearer token and the session handle returned on creation. Do not share session handles with reviewers. Reviews created by local MCP remain private unless selected as the demo. The per-gateway limit is 12 creates and 240 total requests per minute per key.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `fetch failed` or connection refused | Open the homepage on the host. Check that `npm ci` and `npm start` succeeded and that this checkout owns 127.0.0.1:8787. The CLI uses that fixed port, even if a different checkout is listening. |
| Missing `.session.json` | Run commands from the demo checkout. On a fresh install, run `npm run demo` once. Creating a new demo does not recover a lost author handle. |
| Peer sees the homepage or a 404 | Restart the gateway after creating the demo. Use the newly printed gateway link, not a rewritten local link. |
| Peer cannot connect or sees a 502 | Check peer policy, port and firewall, then verify the local server is still running. For a Serve port conflict, inspect `tailscale serve status` before changing any existing service. |
| `403 Local only` or feedback rejected | Use the exact printed origin. The worker checks host and origin; the gateway checks origin on feedback. Do not disable these checks. |

## Encrypted room access

The [stdio bridge](../npm/README.md) creates `/e/` rooms with a saved service key or an injected `DURABLE_PLANS_KEY`. With an injected key, pin `--approved-origin` to a trusted literal independent of `DURABLE_PLANS_ORIGIN`. Reviewers need no service key. A human shares the full link privately; agents use local review IDs, never the link files.

**The stock demo cannot issue keys.** Without provider configuration, `GET /api/challenge` and `POST /api/keys` return 503. A configured Worker needs a stable `ACCOUNT_HASH_SECRET` (at least 32 characters) and the [bindings](environment.md#inventory-tracked-sources-only-names-only) for the chosen tier:

- **Anonymous:** `/api/challenge` returns Turnstile mode and the public site key. `/api/keys` verifies `botToken` with Siteverify, checks the hostname and requires a trusted edge-supplied `CF-Connecting-IP`.
- **GitHub:** `/api/keys` verifies an existing `githubToken` against the configured OAuth App. This is not a sign-in page.

`POST /api/admin/pause` returns 403 unless `ADMIN_SECRET` is set and `X-Admin-Secret` matches. There is no default admin credential.

**Before upgrading existing encrypted rooms:** back up the private store and server data together. Pre-tier keys and rooms without verified ownership are rejected. The new revision reader expects chunked snapshots; there is no automatic conversion of old records. A new service key or link import does not migrate a room. Preserve an isolated copy of the compatible version and verify recovery before switching. Legacy bridge records without an origin work only at the default loopback origin.

## Checks

For an **offline provider test**, run `npm ci`, `npm run build` and `node npm/check.js` from a clean checkout. The check starts its own disposable loopback worker with test bindings and simulated provider responses. It needs neither `npm start` nor real credentials and does not verify live providers.

With `npm start` running, run `npm test` from the same checkout. Expect three passing tests and zero failures. Tests create separate reviews.

Browser tests: with Chromium, `playwright-core` and `@modelcontextprotocol/sdk` available, run `node participation-check.js`, `node collab-check.js`, `node review-ui-check.js` and `node element-check.js`. For `node remote-check.js` set `LAN_ORIGIN` and `TAILNET_ORIGIN` to the exact trusted test gateways (no trailing slash) and optionally `LOCAL_REVIEW_ID` for an ownership isolation test. This harness generates temporary credentials, so never point it at untrusted hosts.

## Production boundary: packaging only

There is no public deployment recipe for this checkout. The worker rejects non-loopback hosts even with provider bindings configured.

To check the Workers bundle **without uploading**, run from the repository root:

```sh
npm run build
WRANGLER_SEND_METRICS=false npx --yes wrangler@4 deploy --dry-run --outdir dist/dry-run --config wrangler.preflight.json
```

Expect `SESSIONS` (Session), `ROOMS` (EncryptedRoom), `CONTROL` (CloudControl) and `--dry-run: exiting now.` The [preflight config](../wrangler.preflight.json) disables workers.dev and preview URLs. This checks packaging, not live migrations, access controls or gateway connectivity. The Node gateways are separate processes.
