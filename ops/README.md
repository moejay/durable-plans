# Private operational summaries

Offline only. No Worker wiring, public endpoint, background export, credentials or network access. Run `node --test ops/metrics.test.js` from the repository root.

## Application window

Cloud integration contract: import `createMetrics` from `ops/metrics.js` in a trusted collector. Use one instance per reporting interval and scope. An isolate's memory resets on eviction and is not a fleet total. This PR does not collect live data. Never pass requests, error objects, identifiers or free text, even hashed. Invalid measurements throw a fixed TypeError; isolate collection failures from request handling and never log the exception.

- Call `request(status, elapsedMs)` once at completion (500 for an unhandled failure, not also at the response boundary). Use elapsed milliseconds, rounded to nearest integer. `errorRate` is the fraction of responses with status 500–599. Empty windows have null rates and latency statistics.
- Call `quotaHit()` or `rateLimitHit()` once at the rejecting decision; a 429 alone doesn't identify the cause. Call `keyIssued()` only after a successful new issuance, never on replay. Compare `keysIssued` across equal, non-overlapping windows for trends.
- `inventory(activeRooms, storageBytes)` replaces both gauges. Supply a consistent census: unexpired, non-deleted rooms and total allocated bytes across in-scope SQLite DOs (sum each `ctx.storage.sql.databaseSize` once). Do not sum repeated samples or substitute payload length or byte-seconds. Without a complete census leave both null.

Pass one private JSON `snapshot()` on stdin: `node ops/report.js < window.json`. To exercise an empty window without a file:

```sh
node --input-type=module -e 'import {createMetrics} from "./ops/metrics.js"; console.log(JSON.stringify(createMetrics().snapshot()))' | node ops/report.js
```

## Cloudflare Workers analytics

From an existing authorized GraphQL Analytics export, select just the `workersInvocationsAdaptive` array for one account, service and time range, requesting only `sum { requests errors }`. Use complete, non-overlapping groups; check for query errors and truncation upstream. Never pipe raw logs or full API responses. For an already scoped, single-account export:

```sh
jq -e 'select((.errors | length) == 0 and (.data.viewer.accounts | length) == 1) | .data.viewer.accounts[0].workersInvocationsAdaptive' export.json | node ops/report.js --workers
```

Reports total requests, invocation errors and their ratio, not the average of group ratios. Adaptive counts may be estimates. These errors are not HTTP 5xx; do not add the two sources. Neither mode accepts labels or arbitrary metadata. Input is limited to 1 MiB; malformed input exits nonzero with a fixed diagnostic. Keep reports private, particularly for small windows.
