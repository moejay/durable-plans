import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createMetrics, summarize, summarizeWorkers } from './metrics.js';

function cli(input, ...args) {
  return spawnSync(process.execPath, [fileURLToPath(new URL('./report.js', import.meta.url)), ...args],
    { input, encoding: 'utf8' });
}

test('window through CLI: separate 429 causes, HTTP errors, timings and latest gauges', () => {
  const m = createMetrics();
  m.inventory(5, 512);
  m.inventory(2, 256);
  m.request(201, 1.8);
  m.keyIssued();
  m.request(429, 4);
  m.quotaHit();
  m.request(429, 5);
  m.rateLimitHit();
  m.request(503, 9);
  const run = cli(JSON.stringify(m.snapshot()));
  assert.equal(run.status, 0);
  assert.equal(run.stderr, '');
  assert.deepEqual(JSON.parse(run.stdout), {
    requests: 4, serverErrors: 1, errorRate: 0.25, quotaHits: 1, rateLimitHits: 1,
    keysIssued: 1, activeRooms: 2, storageBytes: 256, totalLatencyMs: 20,
    meanLatencyMs: 5, maxLatencyMs: 9,
  });
});

test('empty window is unknown, not healthy; snapshots are detached', () => {
  const m = createMetrics();
  const snapshot = m.snapshot();
  snapshot.requests++;
  const report = summarize(m.snapshot());
  assert.equal(report.requests, 0);
  for (const name of ['activeRooms', 'storageBytes', 'meanLatencyMs', 'maxLatencyMs', 'errorRate']) {
    assert.equal(report[name], null);
  }
  m.inventory(0, 0);
  assert.equal(summarize(m.snapshot()).storageBytes, 0);
});

test('invalid updates are atomic and do not echo inputs', () => {
  const m = createMetrics();
  const before = m.snapshot();
  for (const value of ['SENSITIVE', {}, NaN, Infinity, -1, Number.MAX_SAFE_INTEGER + 1]) {
    for (const call of [() => m.request(value, 1), () => m.request(500, value), () => m.inventory(1, value)]) {
      assert.throws(call, { message: 'Invalid aggregate metrics' });
    }
  }
  assert.deepEqual(m.snapshot(), before);
  m.request(200, Number.MAX_SAFE_INTEGER);
  assert.throws(() => m.request(500, 1));
  assert.equal(m.snapshot().requests, 1);
});

test('Cloudflare sums are weighted and independent of HTTP errors', () => {
  const groups = [{ sum: { requests: 2, errors: 1 } }, { sum: { requests: 8, errors: 0 } }];
  const run = cli(JSON.stringify(groups), '--workers');
  assert.equal(run.status, 0);
  assert.deepEqual(JSON.parse(run.stdout), { requests: 10, errors: 1, invocationErrorRate: 0.1 });
  assert.equal(summarizeWorkers([{ sum: { requests: 0, errors: 0 } }]).invocationErrorRate, null);
  assert.throws(() => summarizeWorkers([]));
  assert.throws(() => summarizeWorkers([{ sum: { requests: 0, errors: 1 } }]));
});

test('CLI rejects unexpected dimensions, malformed data and impossible totals without disclosure', () => {
  const row = createMetrics().snapshot();
  for (const args of [
    ['SENSITIVE'], [JSON.stringify({ ...row, title: 'SENSITIVE' })],
    [JSON.stringify({ ...row, storageBytes: 'SENSITIVE' })], [JSON.stringify({ ...row, serverErrors: 1 })],
    [JSON.stringify([{ sum: { requests: 1, errors: 0 }, dimensions: 'SENSITIVE' }]), '--workers'],
    ['', 'SENSITIVE'], ['SENSITIVE'.repeat(140000)],
  ]) {
    const run = cli(...args);
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '');
    assert.equal(run.stderr, 'Expected aggregate JSON on stdin: node ops/report.js [--workers]\n');
  }
});
