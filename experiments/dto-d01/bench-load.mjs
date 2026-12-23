#!/usr/bin/env node
/**
 * D01.4 — concurrency workload.
 *
 *   node experiments/dto-d01/bench-load.mjs <snapshot.json> \
 *     [--clients 1,4,8,16] [--seconds 3] [--out file]
 *
 * One Node event loop serves every request in this process, exactly like the
 * API worker: concurrency here measures queueing and event-loop saturation,
 * not multi-core parallelism. Every client runs the reference listing pipeline
 * (snapshot read + filter + facets + card map) over the same rows.
 *
 * Query modes:
 *   same     — every client asks for the national first page
 *   mixed    — clients rotate over the weighted query list
 *   distinct — every client asks for its own city/category slice
 */
import { performance } from 'node:perf_hooks';
import { runListingPipeline } from './lib/reference-listing.mjs';
import { percentile, round, writeJson } from './lib/measure.mjs';
import { envelopeOf, isControlSnapshot, readSnapshot } from './lib/snapshot.mjs';
import { collectionBytes, toListingRow } from './lib/projections.mjs';

function parseArgs(argv) {
  const out = { snapshot: null, clients: [1, 4, 8, 16], seconds: 3, out: null, projection: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--clients') out.clients = argv[++i].split(',').map(Number);
    else if (arg === '--seconds') out.seconds = Number(argv[++i]);
    else if (arg === '--out') out.out = argv[++i];
    else if (arg === '--projected') out.projection = true;
    else if (!out.snapshot) out.snapshot = arg;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.snapshot) {
  console.error('usage: bench-load.mjs <snapshot.json> [--clients 1,4,8,16] [--seconds 3] [--projected]');
  process.exit(2);
}

const loaded = await readSnapshot(args.snapshot);
const sourceRows = loaded.snapshot.sessions;
const rows = args.projection ? sourceRows.map((row) => toListingRow(row)) : sourceRows;
const envelope = envelopeOf(loaded.snapshot);
const nowMs = Date.parse('2026-12-23T07:30:00.000Z');

const cities = [...new Set(rows.map((row) => row.citySlug).filter(Boolean))];
const categories = [...new Set(rows.map((row) => row.category).filter(Boolean))];
const mixedQueries = [
  { sort: 'time' },
  { sort: 'popular' },
  { sort: 'price' },
  { sort: 'time', date: 'weekend' },
  { sort: 'time', q: 'музей' },
  { sort: 'time', minPrice: 1000, maxPrice: 4000 },
];

function queryFor(mode, clientIndex) {
  if (mode === 'same') return mixedQueries[0];
  if (mode === 'mixed') return mixedQueries[clientIndex % mixedQueries.length];
  return clientIndex % 2 === 0
    ? { sort: 'time', city: cities[clientIndex % cities.length] }
    : { sort: 'time', category: categories[clientIndex % categories.length] };
}

async function runMode(mode, clients, seconds) {
  const deadline = performance.now() + seconds * 1000;
  const latencies = [];
  let requests = 0;

  async function client(index) {
    while (performance.now() < deadline) {
      const query = queryFor(mode, index);
      const started = performance.now();
      runListingPipeline(rows, query, { limit: 24, nowMs });
      latencies.push(performance.now() - started);
      requests += 1;
      // Yield to the loop between requests so queueing is observable.
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  await Promise.all(Array.from({ length: clients }, (_, index) => client(index)));
  return {
    clients,
    requests,
    rps: round(requests / seconds, 1),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    maxMs: latencies.length ? round(Math.max(...latencies), 3) : null,
  };
}

const results = { same: [], mixed: [], distinct: [] };
for (const clients of args.clients) {
  for (const mode of Object.keys(results)) {
    results[mode].push(await runMode(mode, clients, args.seconds));
  }
}

const report = {
  kind: 'd01.load',
  generatedAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform },
  dataset: {
    path: loaded.filePath,
    sha256: loaded.sha256,
    controlSnapshotMatch: isControlSnapshot(loaded.sha256),
    archival: !isControlSnapshot(loaded.sha256),
    envelope,
    rows: rows.length,
    collectionBytes: collectionBytes(rows),
    projected: args.projection,
  },
  model: {
    mode: 'single event loop, setImmediate yield between requests',
    limit: 24,
    note: 'Concurrency measures queueing and saturation; it is not multi-core throughput.',
  },
  results,
};

if (args.out) writeJson(args.out, report);
console.log(JSON.stringify(report, null, 2));
