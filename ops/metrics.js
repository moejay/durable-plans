// One owner per measurement window. No labels, event objects, clocks or I/O.
function check(valid) {
  if (!valid) throw new TypeError('Invalid aggregate metrics');
}

function count(value) {
  check(Number.isSafeInteger(value) && value >= 0);
  return value;
}

function fields(row, names) {
  check(row && typeof row === 'object' && !Array.isArray(row));
  check(Object.keys(row).length === names.length && names.every(k => Object.hasOwn(row, k)));
}

const initial = Object.freeze({
  requests: 0, serverErrors: 0, quotaHits: 0, rateLimitHits: 0, keysIssued: 0,
  totalLatencyMs: 0, maxLatencyMs: 0, activeRooms: null, storageBytes: null,
});

export function createMetrics() {
  const data = { ...initial };
  return {
    request(status, elapsedMs) {
      check(Number.isInteger(status) && status >= 100 && status <= 599);
      check(Number.isFinite(elapsedMs) && elapsedMs >= 0 && elapsedMs <= Number.MAX_SAFE_INTEGER);
      const ms = Math.round(elapsedMs);
      const total = count(data.totalLatencyMs + ms);
      data.requests = count(data.requests + 1);
      if (status >= 500) data.serverErrors++;
      data.totalLatencyMs = total;
      data.maxLatencyMs = Math.max(data.maxLatencyMs, ms);
    },
    quotaHit() { data.quotaHits = count(data.quotaHits + 1); },
    rateLimitHit() { data.rateLimitHits = count(data.rateLimitHits + 1); },
    keyIssued() { data.keysIssued = count(data.keysIssued + 1); },
    inventory(activeRooms, storageBytes) {
      count(activeRooms);
      count(storageBytes);
      data.activeRooms = activeRooms;
      data.storageBytes = storageBytes;
    },
    snapshot() { return { ...data }; },
  };
}

export function summarize(row) {
  fields(row, Object.keys(initial));
  const result = {};
  for (const [name, defaultValue] of Object.entries(initial)) {
    const value = row[name];
    result[name] = defaultValue === null && value === null ? null : count(value);
  }
  const { requests, serverErrors, totalLatencyMs, maxLatencyMs, activeRooms, storageBytes } = result;
  check((activeRooms === null) === (storageBytes === null));
  check(serverErrors <= requests && maxLatencyMs <= totalLatencyMs && totalLatencyMs <= requests * maxLatencyMs);
  return {
    ...result,
    errorRate: requests ? serverErrors / requests : null,
    meanLatencyMs: requests ? totalLatencyMs / requests : null,
    maxLatencyMs: requests ? maxLatencyMs : null,
  };
}

// Separate source: Cloudflare invocation errors are not HTTP 5xx responses.
export function summarizeWorkers(groups) {
  check(Array.isArray(groups) && groups.length > 0);
  let requests = 0, errors = 0;
  for (const group of groups) {
    fields(group, ['sum']);
    const { sum } = group;
    fields(sum, ['requests', 'errors']);
    const n = count(sum.requests), failed = count(sum.errors);
    check(failed <= n);
    requests = count(requests + n);
    errors = count(errors + failed);
  }
  return { requests, errors, invocationErrorRate: requests ? errors / requests : null };
}
