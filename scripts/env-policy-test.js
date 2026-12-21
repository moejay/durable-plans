import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const cwd = mkdtempSync(join(tmpdir(), 'dp-index-'));
const opts = { cwd, env: { PATH: process.env.PATH, HOME: cwd }, stdio: 'ignore' };
const git = (...args) => execFileSync('git', args, opts);
const check = expected => assert.equal(spawnSync(process.execPath,
  [resolve('scripts/check-env.js')], opts).status, expected);
const file = '.env.project';
const approved = readFileSync(file);
const write = (name, data) => writeFileSync(join(cwd, name), data);
try {
  git('init', '-q');
  write(file, approved);
  git('add', '-f', file);
  write(file, 'DURABLE_PLANS_ORIGIN=localhost');
  check(0); // unstaged edit must not affect the verdict
  git('add', file);
  write(file, approved);
  check(1);
  git('add', file);
  for (const [name, marker] of [
    ['.env.keys', ''], ['.dev.vars', ''], ['backup.key', ''],
    ['notes', 'DOTENV_PRIVATE_' + 'KEY_PROJECT='],
    ['notes', '-----BE' + 'GIN PRIVATE KEY-----'],
    ['notes', 'ADMIN_' + 'SECRET='],
  ]) {
    write(name, marker);
    git('add', '-f', name);
    check(1);
    git('rm', '-f', name);
  }
  check(0);
  console.log('Isolated index policy tests passed');
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
