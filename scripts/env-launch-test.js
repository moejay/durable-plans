import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Supply the trusted source or installed bin directly, never a PATH lookup.
const bridge = resolve(process.argv[2]);
const bin = resolve('node_modules/.bin/dotenvx');
const cwd = mkdtempSync(join(tmpdir(), 'dp-launch-'));
const env = { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd };
const file = '.env.project';
const pin = 'http://127.0.0.1:8787'; // trusted launcher policy, never read from env
const canary = randomUUID();
try {
  const result = spawnSync(bin, ['set', '--plain', '-f', file, 'DURABLE_PLANS_ORIGIN',
    'http://127.0.0.1:8787'], { cwd, env, stdio: 'ignore' });
  assert.equal(result.status, 0);
  const guard = join(cwd, 'guard.cjs');
  writeFileSync(guard, `
    function deny() {
      require('node:fs').writeFileSync('network-attempt', '');
      process.exit(99);
    }
    globalThis.fetch = deny;
    require('node:net').Socket.prototype.connect = deny;
  `);
  const input = ['initialize', 'ping'].map((method, id) =>
    JSON.stringify({ jsonrpc: '2.0', method, id: id + 1, params: {} }) + '\n').join('');
  const command = bridge.endsWith('.js') ? [process.execPath, bridge] : [bridge];
  function launch(overrides, accept) {
    const { status, stdout, stderr } = spawnSync(bin, ['run', '--quiet', '--strict', '--redact',
      '-f', file, '--', ...command, '--approved-origin', pin], {
      cwd, env: { ...env, NODE_OPTIONS: `--require=${JSON.stringify(guard)}`, DURABLE_PLANS_KEY: canary, ...overrides }, input,
      encoding: 'utf8', timeout: 15000,
    });
    assert.ok(!existsSync(join(cwd, 'network-attempt')), 'Unexpected network attempt');
    assert.ok(!(stdout + stderr).includes(canary), 'Credential disclosure');
    assert.equal(status, accept ? 0 : 1);
    if (!accept) {
      assert.ok(stdout === '', 'Rejected startup wrote to stdout');
      assert.ok(stderr === 'Origin not approved. Pin the trusted service with --approved-origin and check DURABLE_PLANS_ORIGIN.\n', 'Unexpected startup diagnostic');
      return;
    }
    assert.ok(stderr === '', 'Unexpected launcher diagnostics');
    const lines = stdout.split('\n');
    assert.ok(lines.pop() === '' && lines.length === 2, 'Unexpected stdout framing');
    for (const [i, line] of lines.entries()) {
      let rpc;
      try { rpc = JSON.parse(line); } catch { throw Error('Non-JSON stdout'); }
      assert.ok(rpc?.jsonrpc === '2.0' && rpc.id === i + 1 && rpc.result && !('error' in rpc));
    }
  }
  launch({}, true);
  launch({ DURABLE_PLANS_ORIGIN: pin }, true);
  launch({ DURABLE_PLANS_ORIGIN: 'http://127.0.0.1:8788' }, false);
  launch({ DURABLE_PLANS_ORIGIN: 'https://example.invalid' }, false);
  console.log('Disposable bridge startup, origin rejection and JSON-RPC framing passed');
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
