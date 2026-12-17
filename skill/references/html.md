Use self-contained .html with inline scripts and styles. No remote resources, cookies or parent DOM access. Call review.submit({choice:'B', reason:'simpler'}) from a `<button type="button">` click handler. Native form submission, including submit events, is disabled. The reviewer confirms in the outer page. Do not include secrets. Keep JSON below 8 KB. Responses are shared with everyone in this local session.

Mix {path:'App',url:'https://example.org/preview'} targets with {path,content} files. A URL is live, not snapshotted or fetched by MCP. Review only trusted sites using your own browser when authorized. Embedding is sandboxed and may be blocked. Never claim you inspected a preview without seeing it.

Use review_comment for quotes, whole-file notes and replies including on questionnaires. For HTML forms, send kind:'response',payload:{...} instead of message. Only submit answers you are authorized to share.

For provided .html documents, element selection works automatically. For a sandbox you control, include `<script defer src="https://YOUR-REVIEW-HOST/review.js"></script>` in the preview build (use the review origin, not /mcp). No key or session ID. Only use a trusted host; keep sandbox and frame policies intact. The site must allow embedding and loading that script. Plain URL targets still work without the script but use viewport pins only.

On connected previews use `pin:{selector:'#checkout'}` or a unique simple .class, tag or direct child path with :nth-of-type(n). Optional x,y are fractions within that element; add w,h for an area. Prefer stable HTML IDs. Without selector the same fractions refer to the visible viewport, not the scrolled document. Optional viewportWidth/viewportHeight are CSS pixels. Only use selectors you actually inspected.
