import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// Read the index, not working copies (including on a fresh CI checkout).
const git = (...args) => execFileSync('git', args, {
  stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024,
});
const forbidden = /(?:^|\/)(?:\.env|\.dev\.vars|id_(?:rsa|dsa|ecdsa|ed25519))|\.(?:env|pem|key|keys|p12|pfx)(?:$|[./])/i;
const privateMaterial = /-----BEGIN [^-\n]*PRIVATE KEY-----|\bDOTENV_PRIVATE_KEY\w*['"]?\s*[:=]|^\s*(?:export\s+)?(?:DURABLE_PLANS_KEY|ADMIN_SECRET|CF_TURNSTILE_SECRET)\s*=/im;
const approved = 'eb650e64c04fd5eac92f48019f1f428ca4e8b8156c91bbde06caecba659dbda9';

function check() {
  let found = false;
  for (const entry of git('ls-files', '--stage', '-z').toString().split('\0')) {
    if (!entry) continue;
    const [mode, oid, stage] = entry.slice(0, entry.indexOf('\t')).split(' ');
    const name = entry.slice(entry.indexOf('\t') + 1);
    if (stage !== '0') return false;
    if (name !== '.env.project' && forbidden.test(name)) return false;
    if (mode === '160000') continue;
    const blob = git('cat-file', 'blob', oid);
    const text = blob.toString().replaceAll('\0', '');
    if (privateMaterial.test(text)) return false;
    if (name === '.env.project') {
      if (mode !== '100644' || !/^DOTENV_PUBLIC_KEY_PROJECT="0[23][a-f0-9]{64}"\nDURABLE_PLANS_ORIGIN=encrypted:[A-Za-z0-9+/]{132,}={0,2}\n$/.test(text)) return false;
      // No decryption in CI. Require explicit review even for opaque substitutions.
      if (createHash('sha256').update(blob).digest('hex') !== approved) return false;
      found = true;
    }
  }
  return found;
}

let ok = false;
try { ok = check(); } catch { /* Never dump Git output or suspect content. */ }
if (!ok) {
  console.error('Environment policy failed: inspect staged files privately; see docs/environment.md.');
  process.exit(1);
}
console.log('Staged environment policy passed');
