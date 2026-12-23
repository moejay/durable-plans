import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

import { isAlias, isScalar, parseAllDocuments, visit } from 'yaml';

const fixture = 'test/fixtures/dotenvx/.env.project';
const project = '.env.project';
// Accept only the exact CLI serialization or its bare literal equivalent.
function plain(text, name, value) {
  const line = text.endsWith('\n') ? text.slice(0, -1) : text;
  return line === `${name}="${value}"` || line === `${name}=${value}`;
}
const workerAndClientSecrets = /DURABLE_PLANS_KEY|ADMIN_SECRET|CF_TURNSTILE_SECRET|ACCOUNT_HASH_SECRET|GITHUB_CLIENT_SECRET/;
const secretName = new RegExp(String.raw`^(?:${workerAndClientSecrets.source}|DOTENV_PRIVATE_KEY\w*)$`, 'i');

// Walk syntax nodes, not expanded objects: inspect every document and mapping
// (including JSON flow syntax), without expanding aliases or logging diagnostics.
function safeConfig(text) {
  for (const doc of parseAllDocuments(text, { logLevel: 'silent', prettyErrors: false })) {
    if (doc.errors.length) return false;
    let safe = true;
    visit(doc, {
      Pair(_, pair) {
        const key = isAlias(pair.key) ? pair.key.resolve(doc) : pair.key;
        if (!isScalar(key) || secretName.test(String(key.value))) {
          safe = false;
          return visit.BREAK;
        }
      },
    });
    if (!safe) return false;
  }
  return true;
}

// Read the index, not working copies (including on a fresh CI checkout).
const git = (...args) => execFileSync('git', args, {
  stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024,
});
const forbidden = /(?:^|\/)(?:\.env|\.dev\.vars|id_(?:rsa|dsa|ecdsa|ed25519))|\.(?:env|pem|key|keys|p12|pfx)(?:$|[./])/i;
// Assignments can follow env, other assignments or shell operators mid-line.
const privateMaterial = new RegExp(
  String.raw`-----BEGIN [^-\n]*PRIVATE KEY-----|\bDOTENV_PRIVATE_KEY\w*['"]?\s*[:=]|\b(?:${workerAndClientSecrets.source})\b['"]?\s*\+?=`, 'i');
const approved = 'eb650e64c04fd5eac92f48019f1f428ca4e8b8156c91bbde06caecba659dbda9';

function check() {
  let found = false;
  for (const entry of git('ls-files', '--stage', '-z').toString().split('\0')) {
    if (!entry) continue;
    const [mode, oid, stage] = entry.slice(0, entry.indexOf('\t')).split(' ');
    const name = entry.slice(entry.indexOf('\t') + 1);
    if (stage !== '0') return false;
    if (name !== fixture && name !== project && forbidden.test(name)) return false;
    if (mode === '160000') continue;
    const blob = git('cat-file', 'blob', oid);
    const text = blob.toString().replaceAll('\0', '');
    if (privateMaterial.test(text)) return false;
    // YAML also accepts non-JSON syntax. Validate JSON before walking its nodes.
    if (/\.json$/i.test(name)) JSON.parse(text);
    if (/\.(?:json|ya?ml)$/i.test(name) && !safeConfig(text)) return false;
    if (name === project || name === fixture) {
      if (mode !== '100644' || !blob.equals(Buffer.from(text))) return false;
      if (name === project) {
        if (!plain(text, 'DURABLE_PLANS_ORIGIN', 'http://127.0.0.1:8787')) return false;
      } else {
        // Freeze both original fixture lines, including their terminating LF.
        const lines = text.split('\n');
        const pinned = lines.slice(0, 2).join('\n') + '\n';
        if (!/^DOTENV_PUBLIC_KEY_PROJECT="0[23][a-f0-9]{64}"\nDURABLE_PLANS_ORIGIN=encrypted:[A-Za-z0-9+/]{132,}={0,2}\n$/.test(pinned)) return false;
        if (lines.length < 3 || createHash('sha256').update(pinned).digest('hex') !== approved) return false;
        const extra = lines.slice(2).join('\n');
        if (extra && !plain(extra, 'LAN_IP', '127.0.0.1')) return false;
        found = true;
      }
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
