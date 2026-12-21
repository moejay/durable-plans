import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

// Never inherit credentials, load developer files or relay dotenvx output.
const bin = resolve('node_modules/.bin/dotenvx');
const cwd = mkdtempSync(join(tmpdir(), 'dp-env-'));
const file = '.env.project';
function run(...args) {
  return spawnSync(bin, args, {
    cwd, env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd },
    stdio: 'ignore', timeout: 15000,
  }).status;
}
try {
  const origin = 'http://127.0.0.1:8787';
  const path = join(cwd, file);
  writeFileSync(path, `DURABLE_PLANS_ORIGIN=${origin}\n`, { mode: 0o600 });
  const check = ['run', '--quiet', '--strict', '--redact', '-f', file, '--', process.execPath, '-e',
    `process.exit(process.env.DURABLE_PLANS_ORIGIN === '${origin}' ? 0 : 2)`];
  if (run('encrypt', '-f', file) !== 0) throw Error('Encryption failed');
  // Mirror the two-line tracked format without dotenvx banner comments.
  const lines = readFileSync(path, 'utf8').split('\n').filter(line => line && !line.startsWith('#'));
  writeFileSync(path, lines.join('\n') + '\n');
  if (run(...check) !== 0) throw Error('Roundtrip failed');
  rmSync(join(cwd, '.env.keys'));
  if (run(...check) !== 1) throw Error('Expected missing key rejection');
  const encrypted = readFileSync(path, 'utf8');
  if (encrypted.includes(origin) || !encrypted.includes('encrypted:')) throw Error('Expected ciphertext');

  console.log('Disposable dotenvx roundtrip and missing-key check passed');
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
