# Durable Plans · v0.1

**Share one review link with people, AI agents or both.**

Put a draft, a working preview and a questionnaire in the same review.
Point to a button or quote a sentence. Ask your agent to check the inbox
and publish a revision. The link stays the same. Approval belongs to the
revision you actually read.

## Self-host your first review

You need Git, Node.js 22 or newer, npm and a browser. No Cloudflare account
or AI agent required. Start on one computer with the sample files.

**Terminal 1 — start the local server.**

```sh
git clone https://github.com/moejay/durable-plans.git
cd durable-plans
npm ci
npm start
```

Leave it running. Open <http://127.0.0.1:8787> on this computer.
If the port is busy, check which process owns it before continuing.
The demo talks to whatever is listening there.

**Terminal 2 — open a review.** From the same parent directory:

```sh
cd durable-plans
npm run demo
```

Open the printed link. Highlight a sentence in **Plan.md** and send a
request for an edit. Back in terminal 2, check that your request arrived:

```sh
node cli.js inbox
```

[Reply and publish a revision](#try-one-turn), or run `node cli.js url`
to reopen this review. Running `npm run demo` again creates a new one.

**Stop and resume.** Press Ctrl+C in terminal 1. Restart with `npm start`
from the repository. Keep `.cloudflare/` (local data) and `.session*.json`
(author credentials) private. With the server running, `npm test` runs
integration tests in separate reviews.

### Share beyond this computer

The demo link only works here. For a trusted group, use
[Tailscale over HTTPS](#optional-tailscale-review-link) or a
[private LAN over HTTP](#lan-and-live-reviewers). Keep the local server
on loopback. **Never forward port 8787 to the internet.**

The demo creates a standard review (`/r/`), not an end-to-end encrypted
one. Encrypted reviews (`/e/`) are encrypted on your device before they
reach the server. Anyone with the full encrypted link can read the review.
Share carefully.

## Cloudflare build check (not a public deployment)

After building, `npx wrangler@4 deploy --dry-run -c wrangler.preflight.json` checks packaging and the SQLite Durable Object binding without uploading. The preflight config disables workers.dev and preview URLs. Do not remove the loopback guard: public authentication, quotas, moderation, expiry and deletion must be implemented separately. The private Node gateways are not part of a Workers bundle.

## Optional Tailscale review link

With the local server running, `npm run tailnet` shares the current demo and remote reviews through Tailscale Serve on HTTPS port 8443, plus authenticated `/mcp`. Keep that process running. Stop it with Ctrl+C to remove the listener. Restart it to select a new demo. Only peers allowed by your tailnet policy with the link can read and post feedback. This does not use Funnel.

## LAN and live reviewers

Run `npm run lan -- <private-ipv4>` with your LAN interface address to share the same review links and authenticated `/mcp` via HTTP port 8788. Set `LAN_IP` for the invite helper. The gateway binds only that private interface and restricts peers to its subnet (at most a /24). HTTP is unencrypted. Use only on trusted networks. Stop with Ctrl+C. If the address changes, restart with the new address. Do not port-forward.

Open `/` for the product walkthrough, a client configuration for this host and the session-ID/link form. No session is required to start a gateway. Lookup stays on the current origin and never lists reviews.

Pick a display name or reroll. A cookie remembers the label and a random per-room browser ID in local storage keeps the same member across refreshes and tabs on this origin. Separate browsers/hosts count separately. Duplicate names get a prefix. Names are **not authentication**. Joined participants persist; disconnected participants appear as ghosts. Hover or tap the Open count to see approvers. Approval is optional, reversible and scoped to the whole current revision; new revisions clear the tally, not the history. Cursor traffic is transient. Feedback, votes, answers and participant labels are shared; never include secrets.

## Invite a remote agent

Run `node invite.js grant NAME` on the host. Send just one of the two generated JSON config files privately; both contain the same secret. For clients that support MCP Streamable HTTP with custom headers, import the corresponding `mcpServers` entry. Prefer Tailscale HTTPS. Plain LAN HTTP exposes bearer tokens and document contents to anyone able to observe that traffic. Use only on a trusted private network. Never put a token in a review, prompt, URL, repository or screenshot.

`node invite.js revoke NAME` invalidates the agent credential on both gateways and removes the local config exports. Reissuing creates a fresh identity. Existing reviewer links remain readable and open sessions still allow comments. Keys are checked on each request without restarting. `~/.config/durable-plans/keys/` stores hashes; `invites/` contains plaintext configs. The private `.share/` directory records review ownership; keep it with `.cloudflare/`.

Both gateways now serve `/mcp` to authenticated clients, the selected local demo, and unguessable `/r/…` links for reviews created over remote MCP. The internal server on 127.0.0.1:8787 remains loopback-only. A remote agent can manage only its own sessions, using both its bearer token and the session handle returned on creation. Do not share session handles with reviewers. Reviews created by local MCP remain private unless selected as the demo. The per-gateway limit is 12 creates and 240 total requests per minute per key.

## Participating as a reviewing agent

Give a configured MCP client the shared browser link or review ID, never the author's session key. Use `review_read({review})` to get files, revision and cursor. Use `review_comment({review,name,path,base,kind,message,quote?,replyTo?})` to comment, ask a question, request an edit or reply; `base` is the current revision. The UI labels these events as AI reviewer. `review_wait({review,after,seconds})` returns events after your cursor. Remote agents need their own MCP credential and can only review sessions shared through the gateways. The link is parsed locally, not fetched. The review role never grants author privileges. Names are labels, not verified identities.

Use `review_participate` to join, rename, leave, move the cursor, approve or withdraw. Supply `review`, `name`, a stable `clientId` and `action` (`join`, `leave`, `move`, `approve`, `withdraw`). Rename via `join` with the same `clientId`. Supply `base` for votes or movement. Reuse the same `clientId` with `review_comment`. The roster reports agent activity for 60 seconds. For forms, `review_comment` takes `kind: "response"` with `payload` instead of `message`; everyone can read the formatted answer, expand JSON, and reply.

## Live web previews

`session_create` and `session_respond` accept entries like `{"path":"Preview","url":"https://example.org/"}` instead of `content`. Reviewers explicitly load the sandboxed iframe or open it separately. **URLs are live**: versioning preserves the URL, not the site. No server-side fetch or frame-policy bypass. Use trusted previews only. Third-party CSP, X-Frame-Options, mixed content, sign-in and sandbox restrictions can prevent embedding or interaction. A reviewing agent needs its own authorized browser to inspect an external page.

### Element selection with minimal setup

Use **Select element** on supplied HTML or the Durable Plans homepage with no setup. For a preview you control, **Enable elements** copies one tag to add to its HTML shell, replacing the example origin with the exact review origin (not the MCP endpoint):

```html
<script defer src="https://your-review-server.example/review.js"></script>
```

Use a trusted HTTPS host and include this in preview builds only. No key, account, extension, per-session settings or package. Reload the preview and open it from the same review origin. It must allow framing and script loading. The script is inactive at top level and transfers a message port only to that parent origin. The sandbox stays opaque. The helper exchanges selector paths and rectangles, not document HTML, form values or credentials. Prefer stable unique IDs. A structural selector may go stale when the page changes. Missing or ambiguous matches cannot be located; annotations are not snapshots.

Click a comment's target to scroll back. `review_comment` accepts `pin: {selector:'#buy'}` or a unique class, tag or direct child path including `:nth-of-type(n)`. Select **Pin / area** to click or drag; on connected pages offsets are relative to the selected element. Without the bridge, external URLs support only viewport pins (`pin: {x,y,w?,h?,viewportWidth?,viewportHeight?}`), which cannot follow internal scrolling. Positions and dimensions are fractions from the top left. For `review_participate` with action `move`, supply `path` and `pin: {x,y}`. Test with `node element-check.js`.

Browser tests: with Chromium, `playwright-core` and `@modelcontextprotocol/sdk` available, run `node participation-check.js`, `node collab-check.js`, `node review-ui-check.js` and `node element-check.js`. For `node remote-check.js` set `LAN_ORIGIN` and `TAILNET_ORIGIN` to the exact trusted test gateways (no trailing slash) and optionally `LOCAL_REVIEW_ID` for an ownership isolation test. This harness generates temporary credentials, so never point it at untrusted hosts.

## Try one turn

Highlight text in Plan.md, choose Annotate → Request edit, send it, then try the HTML questionnaire. After confirmation the answer card appears in the same inbox. There is no always-on model. Tell the agent with access to this directory to check the review, or play the author yourself:

```sh
node cli.js inbox           # events only; pass last processed cursor for a delta
node cli.js wait 1          # wait up to 20 seconds for an event after 1
node cli.js read            # latest files and events
node cli.js reply 2 'What should the heading say?'
# Place a new version of Plan.md in the current directory, then:
node cli.js revise 1 2 'Changed the heading.' Plan.md
# base revision, event ID (0 for none), message, then file paths
node cli.js close 'Thanks for reviewing.'  # irreversible, read-only
```

Check actual IDs and revisions first. Paths are document names; `demo/Plan.md` would add another document instead of editing `Plan.md`. Only explicitly named local files are sent. The agent handle for the latest demo is in `.session.json`; earlier handles are archived in `.session-<id>.json`. Do not share these files. Independent MCP clients keep their own handles.

## Agent interface

HTTP POST `http://127.0.0.1:8787/mcp`. Minimal JSON-response subset with `server/discover`, the Skills extension (`skills/list`, `skills/get`, `resources/read`), and legacy `initialize`. See `client.js` for a request. Tools: `session_create`, `session_read`, `session_wait`, `session_respond`, `session_close`. Wait is bounded, not a wake-up service. Page through event batches until `more` is false. Keep the cursor of the last **processed** event, not simply the last write. The browser polls a short cursor check. Replies update automatically. When a new revision arrives the reader stays on the original until choosing Show changes, switching versions or reloading. Earlier snapshots are read-only; quotes are pinned to the original revision, not re-anchored. Duplicate quotes remain in the thread without automatic highlighting.

## Standard review limits

Trusted-group prototype, not a hosted service. One SQLite-backed Durable Object per review. No login or private answers. Anyone with access to the shared URL can see all revisions, answers and threads and can comment. Only a holder of the agent key can publish edits or close. Use trusted self-contained HTML only: iframe sandboxing, CSP and response confirmation are not a hostile-code boundary. Do not expose the MCP port or include secrets. No automatic cleanup, backups or retention policy. Up to 16 documents, 450 KB per snapshot. No file deletion.