# durable-plans-mcp

Local stdio MCP for encrypted Durable Plans reviews. Node 22+, no runtime dependencies. Install from a verified local tarball with `npm install -g ./durable-plans-mcp-0.2.0.tgz`.

Set `DURABLE_PLANS_ORIGIN` to the trusted service origin (HTTPS, or HTTP loopback; default `http://127.0.0.1:8787`) for both setup and your MCP host. Use separate `DURABLE_PLANS_HOME` directories for separate services. Legacy originless records are loopback-default only.

As a human, redirect a private service-key file or pipe your password manager's output into `durable-plans-mcp login < private-key-file`. This validates format and replaces the saved key locally, not online. An injected `DURABLE_PLANS_KEY` overrides the saved key and requires `--approved-origin https://reviews.example.org` (replace the example with your approved canonical origin, no trailing slash). Pin this literal in the trusted launcher, **not** by expanding an environment variable. The bridge checks the effective origin after injection, before starting stdio. Use the same flag without an injected key to pin a deployment that uses local credentials. Never put secrets in arguments, logs, chat or MCP configuration. Configure the host with `{"command":"durable-plans-mcp","args":[]}`. No arguments starts stdio; `--help` shows setup commands.

Service, room and link files are private (0600) under `~/.config/durable-plans/` by default. Protect and back up this directory; files are not encrypted at rest. Use private account ACLs on Windows.

**Encrypted link handoff:** `session_create` returns `readerReview` and `contributorReview`, and `session_share` returns `review`, instead of returning secret URLs. For ID `ROOM.ID`, the human can privately open `links/ROOM/ID.json` under the store and send only its `url` via a secure channel. Reader links allow reading; contributor links also allow feedback. Never let the agent inspect these files. A recipient can open the link in a trusted browser or run `durable-plans-mcp import < private-url-file` (plain URL, not JSON) and give the agent only the resulting local ID as `review`. Reviewers need no service key.

From source: in `npm/`, run `npm pack --dry-run` then `npm pack` with prepack enabled to stage canonical sources. For a disposable local worker on port 8787, run `node npm/check.js` from the repo root.
