# Project environment

Use Node 22 and `npm ci` (dotenvx pinned in devDependencies and lockfile). In a fresh clone install the staged check with `git config --local core.hooksPath .githooks` before committing. If you already use hooks or share a Git config across worktrees, chain `.githooks/pre-commit` from your existing hook instead. Run `npm run env:check` and `npm run env:test`, then `npm start` as in the README. Local workerd, demo and tests require neither dotenvx keys nor cloud credentials. Never point integration tests at a live instance.

## Inventory (tracked sources only, names only)

- MCP bridge: `DURABLE_PLANS_ORIGIN`, `DURABLE_PLANS_HOME`, `DURABLE_PLANS_KEY`.
- LAN, invite and browser checks: `LAN_IP`, `LAN_ORIGIN`, `TAILNET_ORIGIN`, `LOCAL_REVIEW_ID`, `CHROMIUM`.
- Worker: `ADMIN_SECRET`; preflight Durable Object bindings: `CONTROL`, `ROOMS`, `SESSIONS`. `CF_TURNSTILE_SECRET` is comment-only, not an active binding.
- dotenvx: `DOTENV_PUBLIC_KEY_PROJECT`, `DOTENV_PRIVATE_KEY_PROJECT` (external only).

Only the bridge's loopback origin is versioned in `.env.project`. It is a bootstrap example, **not team credentials**: its disposable private key was destroyed. No authorized project recipient, private key custodian or real secrets were provided. No one can decrypt this initial snapshot. Do not provision secrets to its public key. Ordinary local use relies on the matching built-in default. `npm run env:test` regenerates a disposable example in a private temporary directory, checks injection and missing-key failure, and removes the directory.

## Provisioning (authorized maintainers only)

1. Obtain approval for the environment, recipient and custodian. In a trusted clean checkout use the locked `node_modules/.bin/dotenvx` executable by absolute path from a private temporary directory outside Git (umask 077, no inherited dotenvx keys or shell tracing). Create `.env.project` there with **only** the approved non-secret loopback origin assignment from `scripts/env-roundtrip.js`. Run the executable with `encrypt -f .env.project`. Escrow the generated `.env.keys` in the team's approved secret manager, restrict access and verify recovery before removing temporary files. Never print, paste, upload or commit it.
2. Copy only the public-key and encrypted assignment lines, in that order with LF endings, to the tracked file. Verify injection privately against the expected loopback default without displaying values. Update the SHA-256 approval pin in `scripts/check-env.js` after verification. Require crypto and QA review on each replacement. Rotate with a fresh pair and revoke old access on membership changes or suspected exposure.
3. **After replacement only**, inject the matching private key from the secret manager into the trusted launcher and use `npm run --silent mcp:project` for stdio. Start with the origin unset (existing environment wins). The strict command fails without the key. Never run it on unreviewed code or untrusted env files. Supply any authorized client API key separately via restricted process injection; use the platform secret store for Worker secrets, not this file or PR CI. Do not share personal paths, review IDs, local stores or network settings.

The hook and CI inspect the Git index, not unstaged files. Only the exact reviewed two-line encrypted file is accepted. Checks also reject env/key filenames, dotenvx private assignments, PEM private headers and known bare secret assignments elsewhere. These are guardrails, not general secret detection or proof of decryption. Review staged changes privately before pushing; CI cannot undo a leak. If exposed, revoke and rotate first, then coordinate incident cleanup.
