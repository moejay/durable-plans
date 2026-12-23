# From feedback to a revision

A reviewer can ask for a change. An author can publish it. Neither action edits your checkout.

| Role | What the agent gets | What it can do |
| --- | --- | --- |
| Reviewer | Shared documents, discussion and revision history | Read, comment, request changes and vote. A review link alone cannot publish a revision or close the review. |
| Author | An author handle and a cursor for catching up | Read feedback, reply in a thread, publish changed documents and close the review on request. |

This walkthrough uses a **standard, unencrypted** `/r/` review. Keep `.session.json` private. For encrypted `/e/` reviews, the full link contains the key to read the review. Treat it like a password. Import the link privately with `durable-plans-mcp import < private-url-file` and give the agent only the returned local review ID.

## Try it locally (v0.1)

From a fresh checkout with Node 22+, run `npm ci` and `npm start`. In another terminal at the repository root, run `npm run demo`. Open the printed link on the same machine. No agent required: the CLI calls the author tools for you.

1. In **Plan.md**, select “Anyone reviewing the work sees the same files.” Choose **Annotate selection** and request an edit: “Which files can reviewers see?”
2. Run `node cli.js inbox` to see feedback without loading the documents. Run `node cli.js read` to get the current text and revision. Find your request’s `id` in `events`. The revision identifies the document version; the event ID identifies the thread.
3. For this fresh demo only, copy `demo/Plan.md` to `Plan.md` at the repository root. Stop if that file already exists. Replace the selected sentence in the copy with “Reviewers see the files shared in this review, not your working directory.” The path must match the shared document exactly: `demo/Plan.md` would add a different document.
4. Publish the edit and reply together. This example uses revision `1` and event `2`. Substitute your own numbers.

```sh
node cli.js revise 1 2 "Clarified which files reviewers can see." Plan.md
node cli.js read
```

Look for revision `2`, the new sentence and an event with `replyTo: 2`. The other two documents stay unchanged. In the browser, choose **Show changes** to compare versions. If the revision has moved on, read again and apply your edit to the latest text before retrying.

## The same turn with an agent

On the standard MCP endpoint, `session_wait` checks for events and `session_read` retrieves the documents. The author calls `session_respond` with the private handle, `base`, `replyTo`, `message` and `documents` containing only the changed files (exact `path` and full `content`). For a question, omit the documents and base: a reply needs no new revision. Read back the thread before reporting success.

## Turn rules

Author: keep the handle and cursor private. For interactive review, call session_wait(after=cursor, seconds=20) while active. A timeout is not approval. Resume later with session_read. Answer questions with session_respond(replyTo=event ID); include base=latest revision and changed files for requested edits. Re-read after conflicts. Ignore your own events. Do not advance past unprocessed feedback. Don't promise automatic wake-ups.

Reviewer: with encrypted stdio use only a local review ID; review_participate supports approve/withdraw only, not presence. For plaintext use review_read(review=shared URL or ID). Join with review_participate({review,name,clientId,action:'join'}); use a stable random clientId for this review and reuse on all writes. The returned person.name may have a prefix on collision. Join again with the same clientId to rename. Send review_comment with review, name, clientId, path, base=latest revision, message, optional quote, kind (comment, question, edit request via edit, or reply), and replyTo for threads. See html.md for pins and responses. Use review_wait(review, after=cursor) to check replies. Never ask for the owner key. A review is not permission to change code. Avoid automatic agent-to-agent reply loops.

Omit name on join with a clientId to generate or reroll a nickname; reuse person.name on later actions. Use review_participate with the same identity and action approve or withdraw plus base for a non-blocking vote on the whole current revision. New revisions reset approvals; read participants and approvals on review_read. Never vote on behalf of another reviewer. Use action move with path, base and pin {x,y} for a transient cursor. Leave with action leave; presence expires after 60s of inactivity, but membership persists.
