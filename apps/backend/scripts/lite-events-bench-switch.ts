/**
 * DAIBILET Lite (Events read path): P01 benchmark switch publisher.
 *
 * Publishes the next generation from a subset of the snapshot in its own process,
 * so the benchmark driver keeps serving HTTP while the generation is built and
 * swapped - the production publisher also runs outside the API process.
 *
 * Usage: node --import tsx scripts/lite-events-bench-switch.ts \
 *   --snapshot <file> --dir <generations dir> --sequence 2 [--lease 21600000]
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { publishLiteEventsGeneration } from '../src/lite-events-generation.js';
import { buildLiteEventsProjection } from '../src/lite-events-projection.js';
import { readAuditSnapshot, subsetAuditSessions } from '../src/lite-events-audit-support.js';

const { values } = parseArgs({
  options: {
    snapshot: { type: 'string' },
    dir: { type: 'string' },
    sequence: { type: 'string', default: '2' },
    lease: { type: 'string', default: '21600000' },
  },
});

const snapshot = readAuditSnapshot(path.resolve(values.snapshot ?? ''));
const subset = subsetAuditSessions(snapshot.sessions, 7);
const started = performance.now();
const projection = buildLiteEventsProjection({
  sessions: subset,
  filterSessions: subset,
  sourceBuiltAt: Date.now(),
  sequence: Number(values.sequence ?? 2),
  builtAt: Date.now(),
});
const buildMs = performance.now() - started;
const publishStarted = performance.now();
publishLiteEventsGeneration(path.resolve(values.dir ?? ''), {
  manifest: projection.manifest,
  files: projection.files,
  leaseMs: Number(values.lease ?? 21_600_000),
  now: Date.now(),
});
const publishMs = performance.now() - publishStarted;
process.stdout.write(`${JSON.stringify({ buildMs: Math.round(buildMs), publishMs: Math.round(publishMs), events: projection.manifest.facets.events })}\n`);
