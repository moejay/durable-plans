# durable-plans-mcp

Local stdio MCP for encrypted Durable Pair reviews. Node 22+, no runtime dependencies. Install from a verified local tarball with `npm install -g ./durable-plans-mcp-0.2.0.tgz`.

## Upgrading an existing launcher

**If you inject `DURABLE_PLANS_KEY`, update the launcher before restarting.** The bridge now requires `--approved-origin` with that key. Without the flag, or if the effective `DURABLE_PLANS_ORIGIN` differs from the approved origin, startup stops before stdio or network access.

For example, for the default local service:

```json
{"command":"durable-plans-mcp","args":["--approved-origin","http://127.0.0.1:8787"]}
```

For a hosted service, replace the example with its approved HTTPS origin (scheme, host and non-default port, no trailing slash). Pin that literal in trusted launcher configuration. **Do not expand `DURABLE_PLANS_ORIGIN` into the flag**: inherited variables can override an environment file. Restart the host and check `tools/list` before creating a review.

An injected key overrides a saved key. If you use only a saved key, no new flag is required. You can still pin the origin as shown above. Encrypted reviews now use local IDs instead of full links; see the handoff below.

## Local setup

Set `DURABLE_PLANS_ORIGIN` to the trusted service origin (HTTPS, or HTTP loopback; default `http://127.0.0.1:8787`) for both setup and your MCP host. Use separate `DURABLE_PLANS_HOME` directories for separate services. Legacy originless records are loopback-default only.

Redirect a private service-key file or pipe your password manager's output into `durable-plans-mcp login < private-key-file`. This validates format and replaces the saved key locally, not online. Never put secrets in arguments, logs, chat or MCP configuration. For a saved key, configure the host with `{"command":"durable-plans-mcp","args":[]}`. No arguments starts stdio; `--help` shows setup commands.

Service, room and link files are private (0600) under `~/.config/durable-plans/` by default. Protect and back up this directory; files are not encrypted at rest. Use private account ACLs on Windows.

**Encrypted link handoff:** `session_create` returns `readerReview` and `contributorReview`, and `session_share` returns `review`, instead of returning secret URLs. For ID `ROOM.ID`, the human can privately open `links/ROOM/ID.json` under the store and send only its `url` via a secure channel. Reader links allow reading; contributor links also allow feedback. Never let the agent inspect these files. A recipient can open the link in a trusted browser or run `durable-plans-mcp import < private-url-file` (plain URL, not JSON) and give the agent only the resulting local ID as `review`. Reviewers need no service key.

From source: in `npm/`, run `npm pack --dry-run` then `npm pack` with prepack enabled to stage canonical sources. From the repo root, run `npm ci && npm run build && node npm/check.js`. The check starts its own disposable worker with offline providers on a random loopback port.
