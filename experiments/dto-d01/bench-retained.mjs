#!/usr/bin/env node
/**
 * D01.2 — retained heap of one projection in a fresh process.
 *
 *   node --expose-gc experiments/dto-d01/bench-retained.mjs <snapshot.json> \
 *     --projection listing|listingFullGroupIds|schedule|detail|aggregate|full
 *
 * A fresh process is the only reliable way to attribute retained memory: heap
 * deltas measured inside a process that already holds several collections are
 * dominated by GC noise. bench-projection.mjs reports bytes and parse cost;
 * this script reports what the adopted generation keeps resident.
 */
import { forceGc, gcHeapUsed, processMemory, round } from './lib/measure.mjs';
import { readSnapshot } from './lib/snapshot.mjs';
import {
  collectionBytes,
  toAggregateRow,
  toDetailRow,
  toListingRow,
  toScheduleRow,
} from './lib/projections.mjs';

function parseArgs(argv) {
  const out = { snapshot: null, projection: 'listing', json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--projection') out.projection = argv[++i];
    else if (argv[i] === '--json') out.json = true;
    else if (!out.snapshot) out.snapshot = argv[i];
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.snapshot) {
  console.error('usage: bench-retained.mjs <snapshot.json> --projection <name>');
  process.exit(2);
}

const builders = {
  full: (rows) => rows,
  listing: (rows) => rows.map((row) => toListingRow(row)),
  listingFullGroupIds: (rows) => rows.map((row) => toListingRow(row, { keepFullGroupIds: true })),
  schedule: (rows) => rows.map((row) => toScheduleRow(row)),
  detail: (rows) => rows.map((row) => toDetailRow(row)),
  aggregate: (rows) => rows.map((row) => toAggregateRow(row)),
};

const build = builders[args.projection];
if (!build) {
  console.error(`unknown projection: ${args.projection}`);
  process.exit(2);
}

forceGc();
const bootHeap = gcHeapUsed();
const loaded = await readSnapshot(args.snapshot);
const rows = loaded.snapshot.sessions;
forceGc();
const before = gcHeapUsed();
const baseline = args.projection === 'full' ? bootHeap : before;

let collection = build(rows);
forceGc();
const after = gcHeapUsed();
const result = {
  kind: 'd01.retained',
  generatedAt: new Date().toISOString(),
  projection: args.projection,
  rows: collection.length,
  collectionBytes: collectionBytes(collection),
  heapBeforeBytes: baseline.heapUsed,
  heapAfterBytes: after.heapUsed,
  retainedHeapBytes: after.heapUsed - baseline.heapUsed,
  retainedRssBytes: after.rss - baseline.rss,
  retainedPssBytes:
    after.pss != null && baseline.pss != null ? after.pss - baseline.pss : null,
  pssSupported: after.pss != null,
  gcRan: after.gcRan,
  memoryAtExit: processMemory(),
  node: process.version,
  platform: process.platform,
};
collection = null;
console.log(JSON.stringify(result, null, 2));
