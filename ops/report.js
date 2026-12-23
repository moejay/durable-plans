import { summarize, summarizeWorkers } from './metrics.js';

try {
  const args = process.argv.slice(2);
  const workers = args.length === 1 && args[0] === '--workers';
  if (args.length && !workers) throw new Error();
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new Error();
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const report = workers ? summarizeWorkers(input) : summarize(input);
  console.log(JSON.stringify(report, null, 2));
} catch {
  // Parser and validation errors may contain input. Never print them.
  console.error('Expected aggregate JSON on stdin: node ops/report.js [--workers]');
  process.exitCode = 1;
}
