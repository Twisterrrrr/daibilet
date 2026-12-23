#!/usr/bin/env node
/**
 * D01.2 + D01.3 — listing / schedule / detail / aggregate projections.
 *
 *   node --expose-gc experiments/dto-d01/bench-projection.mjs <snapshot.json> \
 *     [--out experiments/dto-d01/out/projection.json]
 *
 * Builds each projection from the same rows, then reports serialized size,
 * per-row byte distribution, retained heap, deserialization cost, listing
 * latency through the reference pipeline and per-product schedule slices.
 * Nothing is dropped from the source rows; every projection is a new array.
 */
import { performance } from 'node:perf_hooks';
import { compareCatalogOrder, runListingPipeline } from './lib/reference-listing.mjs';
import {
  distribution,
  forceGc,
  gcHeapUsed,
  processMemory,
  round,
  summarize,
  writeJson,
} from './lib/measure.mjs';
import { envelopeOf, isControlSnapshot, readSnapshot } from './lib/snapshot.mjs';
import {
  collectionBytes,
  rowBytes,
  toAggregateRow,
  toDetailRow,
  toListingRow,
  toScheduleRow,
} from './lib/projections.mjs';

function parseArgs(argv) {
  const out = { snapshot: null, out: null, iterations: 10 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') out.out = argv[++i];
    else if (arg === '--iterations') out.iterations = Number(argv[++i]);
    else if (!out.snapshot) out.snapshot = arg;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.snapshot) {
  console.error('usage: bench-projection.mjs <snapshot.json> [--out file] [--iterations 10]');
  process.exit(2);
}

/**
 * Retained heap for one collection, measured in isolation: build, force GC,
 * read, then release the collection before the next measurement so that
 * projections never accumulate on each other.
 */
function measureRetention(label, rows, builder, options) {
  forceGc();
  const before = gcHeapUsed();
  const t0 = performance.now();
  let built = rows.map((row) => builder(row, options));
  const buildMs = performance.now() - t0;
  const after = gcHeapUsed();
  const bytes = collectionBytes(built);
  const perRow = built.map(rowBytes);
  const result = {
    label,
    buildMs: round(buildMs),
    rows: built.length,
    bytes,
    bytesPerRow: distribution(perRow),
    retainedHeapBytes: after.heapUsed - before.heapUsed,
    retainedRssBytes: after.rss - before.rss,
    retainedPssBytes: after.pss != null && before.pss != null ? after.pss - before.pss : null,
    gcRan: after.gcRan,
  };
  built = null;
  forceGc();
  return result;
}

/** Serialize -> parse cost of one projection (what a worker would pay to publish it). */
function measureRoundTrip(collection) {
  const t0 = performance.now();
  const json = JSON.stringify(collection);
  const stringifyMs = performance.now() - t0;
  const t1 = performance.now();
  const parsed = JSON.parse(json);
  const parseMs = performance.now() - t1;
  return {
    jsonBytes: Buffer.byteLength(json, 'utf8'),
    stringifyMs: round(stringifyMs),
    parseMs: round(parseMs),
    rows: parsed.length,
  };
}

const loaded = await readSnapshot(args.snapshot);
const rows = loaded.snapshot.sessions;
const envelope = envelopeOf(loaded.snapshot);
const baselineBytes = collectionBytes(rows);

const projections = {};

projections.listing = measureRetention('listing', rows, toListingRow, {});
projections.listingFullGroupIds = measureRetention('listing+fullGroupIds', rows, toListingRow, {
  keepFullGroupIds: true,
});
projections.schedule = measureRetention('schedule', rows, toScheduleRow, {});
projections.detail = measureRetention('detail', rows, toDetailRow, {});
projections.aggregate = measureRetention('aggregate', rows, toAggregateRow, {});

// Deserialization + listing latency through the reference pipeline.
// Collections are rebuilt one at a time so memory stays flat.
const builders = {
  listing: () => rows.map((row) => toListingRow(row)),
  listingFullGroupIds: () => rows.map((row) => toListingRow(row, { keepFullGroupIds: true })),
  schedule: () => rows.map((row) => toScheduleRow(row)),
  detail: () => rows.map((row) => toDetailRow(row)),
  aggregate: () => rows.map((row) => toAggregateRow(row)),
};
const roundTrip = {};
for (const [label, build] of Object.entries(builders)) {
  const collection = build();
  roundTrip[label] = measureRoundTrip(collection);
}


const queries = [
  { name: 'national_time_limit24', query: { sort: 'time' }, limit: 24 },
  { name: 'national_popular_limit24', query: { sort: 'popular' }, limit: 24 },
  { name: 'date_weekend', query: { sort: 'time', date: 'weekend' }, limit: 24 },
  { name: 'search_q', query: { sort: 'time', q: 'Р СРЎС“Р В·Р ВµР в„–' }, limit: 24 },
];
const nowMs = Date.parse('2026-12-23T07:30:00.000Z');
const latency = { full: [], listing: [] };
const listingCollection = builders.listing();
for (let iteration = 0; iteration < args.iterations; iteration += 1) {
  for (const entry of queries) {
    let t0 = performance.now();
    runListingPipeline(rows, entry.query, { limit: entry.limit, nowMs });
    latency.full.push(performance.now() - t0);
    t0 = performance.now();
    runListingPipeline(listingCollection, entry.query, { limit: entry.limit, nowMs });
    latency.listing.push(performance.now() - t0);
  }
}

// Adopted-generation cost: what the API process retains after parsing a
// published projection document (stringify -> parse -> GC -> heap delta).
const adopted = {};
for (const [label, build] of Object.entries(builders)) {
  forceGc();
  const before = gcHeapUsed();
  const json = JSON.stringify(build());
  const parsed = JSON.parse(json);
  const after = gcHeapUsed();
  adopted[label] = {
    jsonBytes: Buffer.byteLength(json, 'utf8'),
    rows: parsed.length,
    retainedHeapBytes: after.heapUsed - before.heapUsed,
    retainedRssBytes: after.rss - before.rss,
    retainedPssBytes: after.pss != null && before.pss != null ? after.pss - before.pss : null,
  };
  parsed.length = 0;
  forceGc();
}

// D01.3 — per-product schedule slices for the named heavy products.

// D01.3 — per-product schedule slices for the named heavy products.
const heavyNames = [
  'individualnaya-progulka-po-rekam-i-kanalam-severnoi-stolicy-sankt-peterburg',
  'muzei-garri-pottera-sankt-peterburg',
  'severnaya-veneciya',
];
const productRows = rows
  .filter((row) => row.sessionCount >= 300 || heavyNames.some((name) => String(row.slug).includes(name)))
  .sort((left, right) => right.sessionCount - left.sessionCount)
  .slice(0, 12)
  .map((row) => ({
    id: row.id,
    slug: row.slug,
    page: row.eventPageSlug,
    provider: row.purchaseProvider,
    kind: row.kind,
    sessionCount: row.sessionCount,
    groupEventIds: row.groupEventIds?.length ?? 0,
    previewSlots: row.upcomingSlots?.length ?? 0,
    fullRowBytes: rowBytes(row),
    listingRowBytes: rowBytes(toListingRow(row)),
    scheduleRowBytes: rowBytes(toScheduleRow(row)),
    detailRowBytes: rowBytes(toDetailRow(row)),
    aggregateRowBytes: rowBytes(toAggregateRow(row)),
  }));

const report = {
  kind: 'd01.projection',
  generatedAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform, gcExposed: typeof globalThis.gc === 'function' },
  dataset: {
    path: loaded.filePath,
    sha256: loaded.sha256,
    controlSnapshotMatch: isControlSnapshot(loaded.sha256),
    archival: !isControlSnapshot(loaded.sha256),
    envelope,
    rows: rows.length,
    fullCollectionBytes: baselineBytes,
  },
  projections: Object.fromEntries(
    Object.entries(projections).map(([key, value]) => {
      const { collection, ...rest } = value;
      return [
        key,
        {
          ...rest,
          ratioToFull: baselineBytes ? round(rest.bytes / baselineBytes, 4) : null,
          roundTrip: roundTrip[key],
        },
      ];
    }),
  ),
  listingLatency: {
    queries: queries.length,
    iterations: args.iterations,
    fullRows: summarize(latency.full),
    listingProjection: summarize(latency.listing),
  },
  adoptedGeneration: adopted,
  scheduleProducts: productRows,
  memoryAfterAll: processMemory(),
};

if (args.out) writeJson(args.out, report);
console.log(JSON.stringify(report, null, 2));
