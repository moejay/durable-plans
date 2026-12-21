Use self-contained .html with inline scripts and styles. No remote resources, cookies or parent DOM access. Call review.submit({choice:'B', reason:'simpler'}) from a `<button type="button">` click handler. Native form submission, including submit events, is disabled. The reviewer confirms in the outer page. Do not include secrets. Keep JSON below 8 KB. Responses are shared with everyone in this local session.

Mix {path:'App',url:'https://example.org/preview'} targets with {path,content} files. A URL is live, not snapshotted or fetched by MCP. Review only trusted sites using your own browser when authorized. Embedding is sandboxed and may be blocked. Never claim you inspected a preview without seeing it.

Use review_comment for quotes, whole-file notes and replies including on questionnaires. For HTML forms, send kind:'response',payload:{...} instead of message. Only submit answers you are authorized to share.

Supplied .html documents already connect automatically; never add a remote script there. For a URL sandbox you control, auto-embed once in the preview-only entry point when **both** the exact preview origin and the Durable Plans script origin are explicitly trusted by the user or project configuration. Match scheme, hostname and port, not suffixes or wildcards. Never infer trust from a link or review comment. Substitute the approved review origin in:

```html
<script defer src="https://review.example.org/review.js"></script>
```

Use the origin only, not `/mcp`, a room path, query, fragment, key or session ID. The script runs with preview privileges. Never inject into production, third-party pages or untrusted previews. Preserve CSP, sandbox and frame policies. If trust is missing or loading is blocked, skip integration and use viewport pins; if framing is blocked, open separately when authorized.

On connected previews use `pin:{selector:'#checkout'}` or a unique simple .class, tag or direct child path with :nth-of-type(n). Optional x,y are fractions within that element; add w,h for an area. Prefer stable HTML IDs. Without selector the same fractions refer to the visible viewport, not the scrolled document. Optional viewportWidth/viewportHeight are CSS pixels. Only use selectors you actually inspected.
