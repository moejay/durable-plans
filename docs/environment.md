# Project environment

Use Node 22 and `npm ci` (dotenvx pinned in devDependencies and lockfile). In a fresh clone install the staged check with `git config --local core.hooksPath .githooks` before committing. If you already use hooks or share a Git config across worktrees, chain `.githooks/pre-commit` from your existing hook instead. Run `npm run env:check` and `npm run env:test`, then `npm start` as in the README. Local workerd, demo and tests require neither dotenvx keys nor cloud credentials. Never point integration tests at a live instance.

## Inventory (tracked sources only, names only)

- MCP bridge: `DURABLE_PLANS_ORIGIN`, `DURABLE_PLANS_HOME`, `DURABLE_PLANS_KEY`.
- LAN, invite and browser checks: `LAN_IP`, `LAN_ORIGIN`, `TAILNET_ORIGIN`, `LOCAL_REVIEW_ID`, `CHROMIUM`.
- Worker secrets: `ADMIN_SECRET`, `ACCOUNT_HASH_SECRET`, `CF_TURNSTILE_SECRET`, `GITHUB_CLIENT_SECRET`.
- Public provider identifiers: `CF_TURNSTILE_SITE_KEY`, `GITHUB_CLIENT_ID`. Preflight Durable Object bindings: `CONTROL`, `ROOMS`, `SESSIONS`.
- dotenvx: `DOTENV_PUBLIC_KEY_PROJECT`, `DOTENV_PRIVATE_KEY_PROJECT` (external only).

## Disposable test fixture only

`test/fixtures/dotenvx/.env.project` contains an encrypted loopback origin. Its disposable private key was destroyed. There is no recoverable recipient or provisioned team configuration. Never use this public key for secrets. Local use relies on the built-in default. `npm run env:test` creates a separate temporary example, checks injection and missing-key failure, then removes it.

No operational launcher or team secret file is supplied. Before introducing team configuration, authorized maintainers must approve a new recipient and custodian, escrow the fresh private key in an approved secret manager and verify recovery privately. Require separate crypto and QA review. Keep client credentials in restricted process injection and Worker secrets in the platform secret store, never in PR CI.

## Plain settings and launcher contract

- Root `.env.project` (optional, local project only): exactly `DURABLE_PLANS_ORIGIN` at the built-in loopback origin. From a clean project directory use `node_modules/.bin/dotenvx set --plain -f .env.project DURABLE_PLANS_ORIGIN http://127.0.0.1:8787`.
- `test/fixtures/dotenvx/.env.project` (never launch): the original public key and encrypted origin remain byte-pinned. Only an optional trailing `LAN_IP` set to IPv4 loopback (`127.0.0.1`) is permitted to exercise mixed plain/encrypted storage. Use disposable copies only.

Plain lines accept the CLI's double quotes or the exact bare literal, with optional final LF. No comments, expansion, duplicates, extra names or alternative destinations. No staging or production environment is approved. Adding one requires separate review of both its allowed settings and its independent launcher pin.

For the #4 bridge only, the trusted local launcher contract is:

```sh
node_modules/.bin/dotenvx run --quiet --strict --redact -f .env.project -- durable-plans-mcp --approved-origin http://127.0.0.1:8787
```

Use trusted executables, a reviewed file and a sanitized process environment. Never construct the approval argument from dotenvx, the file, or an inherited variable. Inherited values can win; do not override them silently. The bridge must compare its effective service origin to the independent literal before starting stdio or sending credentials. Do not use an older bridge or retry without the pin. Keep diagnostics off stdout; redaction is not a substitute for secret isolation.

Run `node scripts/env-launch-test.js /path/to/trusted-checkout/mcp-bridge.js` against #4 at `2c914287ac3ce3234f9c7ab9c8aad8375b0db483` as in CI. CI repeats this check with the installed `durable-plans-mcp` executable from an offline local pack of that same revision. The test uses a disposable home and canary, blocks bridge network attempts, and checks JSON-RPC output and silent stdout on rejection.

## Policy

After `npm ci`, the hook and CI inspect the Git index, not unstaged files. Only the two paths below are exempt from the env filename ban. Checks reject key files, private PEM headers, known shell secret assignments and known secret mapping keys anywhere in JSON or YAML (.json, .yaml, .yml), even if empty. Use lists of names for inventories. Malformed documents and complex mapping keys fail closed. These checks are not general secret detection or proof of decryption. Review staged changes privately before pushing; CI cannot undo a leak. If exposed, revoke and rotate first, then coordinate incident cleanup.
