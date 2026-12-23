import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const cwd = mkdtempSync(join(tmpdir(), 'dp-index-'));
const opts = { cwd, env: { PATH: process.env.PATH, HOME: cwd }, stdio: 'ignore' };
const git = (...args) => execFileSync('git', args, opts);
const check = expected => assert.equal(spawnSync(process.execPath,
  [resolve('scripts/check-env.js')], opts).status, expected);
const file = 'test/fixtures/dotenvx/.env.project';
const approved = readFileSync(file);
const write = (name, data) => writeFileSync(join(cwd, name), data);
try {
  git('init', '-q');
  mkdirSync(join(cwd, 'test/fixtures/dotenvx'), { recursive: true });
  symlinkSync(resolve('scripts'), join(cwd, 'scripts'), 'dir');
  write(file, approved);
  git('add', '-f', file);
  write(file, 'DURABLE_PLANS_ORIGIN=localhost');
  check(0); // unstaged edit must not affect the verdict
  git('add', file);
  write(file, approved);
  check(1);
  git('add', file);
  for (const [name, marker] of [
    ['.env.project', approved], ['.env.keys', ''], ['.dev.vars', ''], ['backup.key', ''],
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
  const origin = 'http://127.0.0.1:8787';
  const project = '.env.project';
  const setting = 'DURABLE_PLANS_ORIGIN';
  const setPlain = (path, key, value) => {
    assert.equal(spawnSync(resolve('node_modules/.bin/dotenvx'),
      ['set', '--plain', '-f', path, key, value], opts).status, 0);
    git('add', '-f', path);
    check(0);
  };
  setPlain(project, setting, origin);
  setPlain(file, 'LAN_IP', '127.0.0.1'); // mixed: pinned encryption + plain
  const mixed = readFileSync(join(cwd, file), 'utf8');
  for (const bad of [mixed + 'LAN_IP=127.0.0.1\n', mixed.replace('127.0.0.1', '0.0.0.0'),
    mixed.replace('encrypted:', 'encrypted:A'), mixed + 'UNKNOWN=1\n']) {
    write(file, bad);
    git('add', file);
    check(1);
  }
  write(file, approved);
  git('add', file);
  const assignment = `${setting}=${origin}\n`;
  write(project, assignment);
  git('add', project);
  check(0);
  const providerSecrets = ['ACCOUNT_HASH_SECRET', 'GITHUB_CLIENT_SECRET'];
  const names = ['ADMIN_SECRET', 'CF_TURNSTILE_SECRET', 'DURABLE_PLANS_KEY', 'DOTENV_PRIVATE_KEY_PROJECT', ...providerSecrets];
  for (const bad of [assignment.repeat(2), 'UNKNOWN=1', 'LAN_IP=127.0.0.1',
    ...names.map(name => `${assignment}${name}=dummy`),
    ...['https://example.invalid', origin + '/', origin + '@example.invalid',
      'http://127.0.0.1:8788', '${OTHER}', '$(false)', 'encrypted:dummy', origin + '\0']
      .map(value => `${setting}=${value}`)]) {
    write(project, bad);
    git('add', project);
    check(1);
  }
  git('rm', '-f', project);
  const dummy = 'policy-output-canary';
  for (const [name, data, expected] of [
    ...providerSecrets.flatMap(key => [
      ['launch.sh', `env ${key}=${dummy} node app.js`, 1],
      ['launch.sh', `setup && ${key.toLowerCase()}+=`, 1],
      ['config.json', JSON.stringify({ vars: { [key]: dummy } }), 1],
      ['config.yml', `outer:\n  - '${key.toLowerCase()}':`, 1],
    ]),
    ['launch.sh', `env ${names[0]}=${dummy} node app.js`, 1],
    ['launch.sh', `MODE=test ${names[1]}="${dummy}" node app.js`, 1],
    ['launch.sh', `setup && env '${names[2]}=${dummy}' node app.js`, 1],
    ['launch.sh', `env -u ${names[0]} node app.js`, 0],
    ['config.json', JSON.stringify({ [names[0]]: dummy }), 1],
    ['config.json', JSON.stringify({ nested: [{ [names[1]]: dummy }] }), 1],
    ['config.json', `{"ADMIN\\u005fSECRET":"${dummy}"}`, 1],
    ['config.yml', `outer:\n  - '${names[2]}': |\n      ${dummy}`, 1],
    ['config.yaml', `outer: {"${names[0]}": "${dummy}"}`, 1],
    ['config.yaml', `---\nok: true\n---\n${names[1]}: ${dummy}`, 1],
    ['config.yaml', `outer: [${dummy}`, 1],
    ['config.json', JSON.stringify({ inventory: names }), 0],
    ['config.yml', names.map(key => `- '${key}'`).join('\n'), 0],
  ]) {
    write(name, data);
    git('add', '-f', name);
    for (const [cmd, args] of [
      [resolve('.githooks/pre-commit'), []],
      [process.execPath, ['scripts/check-env.js']],
    ]) {
      // Hide the staged contents for the hook; restore the index copy for CI.
      if (args.length) git('checkout-index', '-f', '--', name);
      else write(name, expected ? '{}' : 'invalid: [');
      const result = spawnSync(cmd, args, { ...opts, stdio: 'pipe', encoding: 'utf8' });
      assert.equal(result.status, expected, `Unexpected policy verdict for ${name}`);
      const output = result.stdout + result.stderr;
      assert.ok(output === (expected
        ? 'Environment policy failed: inspect staged files privately; see docs/environment.md.\n'
        : 'Staged environment policy passed\n'), 'Unexpected policy output');
    }
    git('rm', '-f', name);
  }
  console.log('Isolated index, hook and CI policy tests passed');
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
