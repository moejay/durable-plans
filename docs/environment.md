# Project environment

Use Node 22 and `npm ci` (dotenvx pinned in devDependencies and lockfile). In a fresh clone install the staged check with `git config --local core.hooksPath .githooks` before committing. If you already use hooks or share a Git config across worktrees, chain `.githooks/pre-commit` from your existing hook instead. Run `npm run env:check` and `npm run env:test`, then `npm start` as in the README. Local workerd, demo and tests require neither dotenvx keys nor cloud credentials. Never point integration tests at a live instance.

## Inventory (tracked sources only, names only)

- MCP bridge: `DURABLE_PLANS_ORIGIN`, `DURABLE_PLANS_HOME`, `DURABLE_PLANS_KEY`.
- LAN, invite and browser checks: `LAN_IP`, `LAN_ORIGIN`, `TAILNET_ORIGIN`, `LOCAL_REVIEW_ID`, `CHROMIUM`.
- Worker: `ADMIN_SECRET`; preflight Durable Object bindings: `CONTROL`, `ROOMS`, `SESSIONS`. `CF_TURNSTILE_SECRET` is comment-only, not an active binding.
- dotenvx: `DOTENV_PUBLIC_KEY_PROJECT`, `DOTENV_PRIVATE_KEY_PROJECT` (external only).

## Disposable test fixture only

`test/fixtures/dotenvx/.env.project` contains an encrypted loopback origin. Its disposable private key was destroyed. There is no recoverable recipient or provisioned team configuration. Never use this public key for secrets. Local use relies on the built-in default. `npm run env:test` creates a separate temporary example, checks injection and missing-key failure, then removes it.

Keep operational launchers and root env files out of this bootstrap. Before introducing team configuration, authorized maintainers must approve a new recipient and custodian, escrow the fresh private key in an approved secret manager and verify recovery privately. Require separate crypto and QA review. Keep client credentials in restricted process injection and Worker secrets in the platform secret store, never in PR CI.

## Policy

After `npm ci`, the hook and CI inspect the Git index, not unstaged files. Only the exact pinned fixture is exempt from the env filename ban. Checks reject key files, private PEM headers, known shell secret assignments and known secret mapping keys anywhere in JSON or YAML (.json, .yaml, .yml), even if empty. Use lists of names for inventories. Malformed documents and complex mapping keys fail closed. These checks are not general secret detection or proof of decryption. Review staged changes privately before pushing; CI cannot undo a leak. If exposed, revoke and rotate first, then coordinate incident cleanup.
