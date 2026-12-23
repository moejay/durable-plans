# Daily hygiene checklist

DP Hygiene reviews the scheduled CI run each day (10:17 UTC on the default branch). The run lists remote branches oldest first and repeats PR checks. Local worktrees and unpushed branches are visible only on their host.

- [ ] Check the run and failed PR checks. Reproduce in a clean disposable checkout with Node 22: `bash .github/guard.sh`, `npm ci --ignore-scripts`, `npm run build`, `node --check dist/worker.js`, `node --test test/*.test.js`. For integration tests use `npm start` and, in a second terminal, `npm test` **only** with port 8787 dedicated to that checkout. Stop with Ctrl+C.
- [ ] Review tracked files for private exports and generated data. The guard checks the index against repository ignore rules, additional private paths and common token/key patterns, not all secrets or history. Escalate suspected exposure privately without copying values.
- [ ] Inspect recent diffs for formatting, debug output, unused files and dead code. Check callers, build inputs and CLI entry points before proposing removals. Compare README and `skill/` examples with actual scripts and MCP tools.
- [ ] Compare the remote inventory with `git branch -vv`, `git worktree list --porcelain`, `git branch -a --merged origin/main` and `gh pr list --state open`. Flag merged branches, missing upstreams, orphaned worktrees and branches inactive for 30+ days. Confirm current remote state, open work, unmerged commits, dirty files and owner before recommending action. Exclude main and protected branches. Age alone is not approval.
- [ ] Record date, run link, findings and owner on the board. Report only: never delete branches, prune worktrees, reset files, deploy or publish during a sweep.
