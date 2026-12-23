# Self-host a review on a private network

Start with the [local demo](../README.md#try-a-review-on-your-computer). Keep `npm start` running on the host. The demo uses a local SQLite-backed Durable Object, not a Cloudflare account. Do not bind `workerd` to a public interface, forward its port or put a public proxy in front of it.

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
- The optional encrypted stdio bridge reads `DURABLE_PLANS_KEY` or `service.json` under `~/.config/durable-plans/` by default. Protect this directory, especially `rooms/` (author keys) and `invites/` (bearer configs). Use a secret manager or owner-only files. A gateway invite is not a bridge API key.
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

## Checks

With `npm start` running, run `npm test` from the same checkout. Expect three passing tests and zero failures. Tests create separate reviews.

Browser tests: with Chromium, `playwright-core` and `@modelcontextprotocol/sdk` available, run `node participation-check.js`, `node collab-check.js`, `node review-ui-check.js` and `node element-check.js`. For `node remote-check.js` set `LAN_ORIGIN` and `TAILNET_ORIGIN` to the exact trusted test gateways (no trailing slash) and optionally `LOCAL_REVIEW_ID` for an ownership isolation test. This harness generates temporary credentials, so never point it at untrusted hosts.

## Production boundary: packaging only

There is no public deployment recipe for this checkout. The worker rejects non-loopback hosts. `/api/challenge` uses `local-turnstile-sim`, not real Turnstile verification. The admin pause endpoint has a development fallback for `ADMIN_SECRET`. A real service must fail closed without a managed admin secret and enforce verified anonymous and GitHub account tiers, quotas, view caps, retention and account pauses. Do not treat the local controls as production protection.

To check the Workers bundle **without uploading**, run from the repository root:

```sh
npm run build
WRANGLER_SEND_METRICS=false npx --yes wrangler@4 deploy --dry-run --outdir dist/dry-run --config wrangler.preflight.json
```

Expect `SESSIONS` (Session), `ROOMS` (EncryptedRoom), `CONTROL` (CloudControl) and `--dry-run: exiting now.` The [preflight config](../wrangler.preflight.json) disables workers.dev and preview URLs. This checks packaging, not live migrations, access controls or gateway connectivity. The Node gateways are separate processes.
