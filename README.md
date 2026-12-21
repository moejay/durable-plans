# Durable Plans

**Send a link. Get feedback your agent can act on.**

Share an agent’s draft, a working sandbox and a questionnaire in one review. People can point to an element, quote a paragraph, reply in a thread or approve a revision. A second agent can do the same through MCP. Ask the authoring agent to check for feedback and revise in place. No browser account or always-on agent required.

## Try a review on your computer

Use Git, Node.js 22 and npm. No Cloudflare login, API key or model is needed. This demo stores **plaintext** on your machine. Use sample data and keep port 8787 private.

```sh
git clone https://github.com/moejay/durable-plans.git
cd durable-plans
npm ci
npm start
```

Leave that terminal running. When [the homepage](http://127.0.0.1:8787/) opens, run this in a second terminal **inside `durable-plans`**:

```sh
npm run demo
```

1. Open the printed link. You should see `Plan.md`, `Check-in.html` and `Scope.txt`. Pick a name and choose **Join review**.
2. Choose **Share review → Copy link** and open it in a private window on the same computer. Join as a second reviewer, type a **Comment** and choose **Send**.
3. Run `node cli.js inbox`. Find the comment's `id` and use it in place of `2` in `node cli.js reply 2 'Thanks for the feedback.'` The reply should appear in the browser without a reload.

`node cli.js url` shows the link again. Running `npm run demo` again creates a **different** review. Stop the server with Ctrl+C.

**Sharing with another computer?** `127.0.0.1` always points to the viewer's own computer. Follow the [self-host guide](docs/self-host.md) for private HTTPS sharing, agent invites, troubleshooting and production limitations. Do not expose the local server to the internet.

## Which interface should I use?

- **Local reviews (`/r/`)**: the demo, CLI and HTTP Model Context Protocol (MCP) endpoint below. Anyone who can reach the review link can read all revisions and answers and comment while it's open. Only the author handle can publish revisions or close the review. Use trusted HTML only. A snapshot must contain 1–16 documents and serialize to less than 450,000 UTF-8 bytes. There is no automatic cleanup for these reviews.
- **Encrypted rooms (`/e/`)**: a separate [local stdio bridge](mcp-bridge.js), not a switch on the demo. Reader and contributor links contain key material. See [secret handling](docs/self-host.md#protect-credentials-and-review-data) before using it.

## Work with the local review

Pick a display name or reroll. A cookie remembers the label and a random per-room browser ID in local storage keeps the same member across refreshes and tabs on this origin. Separate browsers/hosts count separately. Duplicate names get a prefix. Names are **not authentication**. Joined participants persist; disconnected participants appear as ghosts. Hover or tap the Open count to see approvers. Approval is optional, reversible and scoped to the whole current revision; new revisions clear the tally, not the history. Cursor traffic is transient. Feedback, votes, answers and participant labels are shared; never include secrets.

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

## Limits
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

See the [agent skill](skill/SKILL.md) for review conventions and the [self-host guide](docs/self-host.md#checks) for tests. Licensed under [Apache-2.0](LICENSE).
