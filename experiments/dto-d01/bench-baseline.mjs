#!/usr/bin/env node
/**
 * D01.1 — baseline read-path reproduction.
 *
 *   node --expose-gc experiments/dto-d01/bench-baseline.mjs <snapshot.json> \
 *     [--label baseline] [--out experiments/dto-d01/out/baseline.json]
 *
 * Measures the current read path over the catalog snapshot:
 *   snapshot size, deserialization cost, retained heap, RSS/PSS,
 *   cold and warm listing latency, SQL trips the path is coded to make,
 *   event-loop lag, and the cost of a generation switch.
 *
 * The snapshot is read-only: the harness never writes outside --out.
 */
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { runListingPipeline } from './lib/reference-listing.mjs';
import {
  distribution,
  forceGc,
  gcHeapUsed,
  processMemory,
  round,
  startEventLoopLagMonitor,
  summarize,
  writeJson,
} from './lib/measure.mjs';
import { envelopeOf, isControlSnapshot, measureParse, readSnapshot } from './lib/snapshot.mjs';
import { LISTING_LIMITS } from './lib/projections.mjs';

function parseArgs(argv) {
  const out = { snapshot: null, label: 'baseline', out: null, iterations: 15 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--label') out.label = argv[++i];
    else if (arg === '--out') out.out = argv[++i];
    else if (arg === '--iterations') out.iterations = Number(argv[++i]);
    else if (!out.snapshot) out.snapshot = arg;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.snapshot) {
  console.error('usage: bench-baseline.mjs <snapshot.json> [--label name] [--out file] [--iterations 15]');
  process.exit(2);
}

/** Representative listing queries (shape from public-catalog-handler query). */
function buildQueries(rows) {
  const cities = [...new Set(rows.map((row) => row.citySlug).filter(Boolean))].slice(0, 3);
  const categories = [...new Set(rows.map((row) => row.category).filter(Boolean))].slice(0, 2);
  const landings = [...new Set(rows.flatMap((row) => row.landingSlugs || []))].slice(0, 2);
  const queries = [
    { name: 'national_time_limit24', query: { sort: 'time' }, limit: 24 },
    { name: 'national_popular_limit24', query: { sort: 'popular' }, limit: 24 },
    { name: 'national_price_limit24', query: { sort: 'price' }, limit: 24 },
    { name: 'national_time_limit600', query: { sort: 'time' }, limit: 600 },
    { name: 'date_weekend', query: { sort: 'time', date: 'weekend' }, limit: 24 },
    { name: 'date_evening', query: { sort: 'time', date: 'evening' }, limit: 24 },
    { name: 'price_range', query: { sort: 'price', minPrice: 500, maxPrice: 3000 }, limit: 24 },
    { name: 'age_filter', query: { sort: 'time', ageMax: 12 }, limit: 24 },
    { name: 'search_q', query: { sort: 'time', q: 'музей' }, limit: 24 },
  ];
  cities.forEach((city, index) => queries.push({ name: `city_${index}`, query: { sort: 'time', city }, limit: 24 }));
  categories.forEach((category, index) =>
    queries.push({ name: `category_${index}`, query: { sort: 'time', category }, limit: 24 }),
  );
  landings.forEach((landing, index) =>
    queries.push({ name: `landing_${index}`, query: { sort: 'time', landing }, limit: 24 }),
  );
  return queries;
}

const boot = processMemory();
const loaded = await readSnapshot(args.snapshot);
const envelope = envelopeOf(loaded.snapshot);
const rows = loaded.snapshot.sessions;
const controlSnapshot = isControlSnapshot(loaded.sha256);

// Retained memory after a forced GC: the number that matters for no-leak claims.
forceGc();
const retained = gcHeapUsed();
const afterLoad = processMemory();

// Deserialization cost, separated from file read.
const parseRuns = [];
for (let i = 0; i < 5; i += 1) {
  const run = measureParse(loaded.filePath);
  parseRuns.push(run.parseMs);
  run.parsed.sessions = null;
}

const queries = buildQueries(rows);
const nowMs = Date.parse('2026-12-23T07:30:00.000Z');
const lagMonitor = startEventLoopLagMonitor(10);
const coldLatency = [];
const warmLatency = [];
const perQuery = {};
const totalsByQuery = {};

for (const entry of queries) {
  const t0 = performance.now();
  const result = runListingPipeline(rows, entry.query, { limit: entry.limit, nowMs });
  coldLatency.push(performance.now() - t0);
  totalsByQuery[entry.name] = { total: result.total, items: result.items.length };
}

for (let iteration = 0; iteration < args.iterations; iteration += 1) {
  for (const entry of queries) {
    const t0 = performance.now();
    runListingPipeline(rows, entry.query, { limit: entry.limit, nowMs });
    const elapsed = performance.now() - t0;
    warmLatency.push(elapsed);
    (perQuery[entry.name] ??= []).push(elapsed);
  }
}
const lag = lagMonitor.stop();

// SQL trips the listing path is coded to make (public-catalog.dto.ts:1883-1990).
const hydrationTargets = rows.filter((row) => {
  if (row.purchaseProvider !== 'TEPLOHOD' && row.purchaseProvider !== 'TICKETSCLOUD') return false;
  return (row.upcomingSlots?.length || 0) < 3;
});
const sqlPerListingRequest = hydrationTargets.length ? 2 : 0;

// Generation switch: parse a second copy while holding the first, then drop it.
const generationSwitch = [];
for (let i = 0; i < 3; i += 1) {
  const before = processMemory();
  const t0 = performance.now();
  const next = measureParse(loaded.filePath);
  const parseMs = performance.now() - t0;
  const peak = processMemory();
  const nextRows = next.parsed.sessions;
  const adoptMs = performance.now() - t0 - parseMs;
  next.parsed.sessions = null;
  const nextIndexes = next.parsed.indexes ?? null;
  next.parsed.indexes = null;
  const released = gcHeapUsed();
  generationSwitch.push({
    parseMs: round(parseMs),
    adoptMs: round(adoptMs),
    rowsAdopted: nextRows?.length ?? null,
    indexesDetached: Boolean(nextIndexes),
    rssBefore: before.rss,
    rssPeak: peak.rss,
    pssPeak: peak.pss,
    heapAfterRelease: released.heapUsed,
    rssAfterRelease: released.rss,
    pssAfterRelease: released.pss,
  });
}

const slotCounts = rows.map((row) => (row.upcomingSlots || []).length);
const groupCounts = rows.map((row) => (row.groupEventIds || []).length);

const report = {
  kind: 'd01.baseline',
  label: args.label,
  generatedAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    totalMemoryBytes: os.totalmem(),
    gcExposed: typeof globalThis.gc === 'function',
  },
  dataset: {
    path: loaded.filePath,
    fileBytes: loaded.fileBytes,
    contentBytes: loaded.contentBytes,
    sha256: loaded.sha256,
    controlSnapshotMatch: controlSnapshot,
    envelope,
    rows: rows.length,
    slotCounts: distribution(slotCounts),
    groupEventCounts: distribution(groupCounts),
    archival: !controlSnapshot,
    archivalReason: controlSnapshot
      ? null
      : 'Control snapshot sha256 a1ddfe97... not present here; numbers describe the supplied dataset only.',
  },
  deserialization: {
    coldReadMs: loaded.readMs,
    coldParseMs: loaded.parseMs,
    coldLoadMs: loaded.loadMs,
    warmParseMs: summarize(parseRuns),
    mode: 'readFile(utf8) + JSON.parse, synchronous on the calling thread',
  },
  memoryBytes: {
    bootRss: boot.rss,
    afterLoad,
    retainedHeapAfterGc: retained.heapUsed,
    retainedRssAfterGc: retained.rss,
    retainedPssAfterGc: retained.pss,
    gcRan: retained.gcRan,
  },
  listingPath: {
    queries: queries.length,
    iterations: args.iterations,
    coldLatency: summarize(coldLatency),
    warmLatency: summarize(warmLatency),
    warmLatencyByQuery: Object.fromEntries(
      Object.entries(perQuery).map(([name, values]) => [name, summarize(values)]),
    ),
    totalsByQuery,
    hydrationTargetRows: hydrationTargets.length,
    hydrationRatio: round(hydrationTargets.length / rows.length, 4),
    sqlQueriesPerListingRequest: sqlPerListingRequest,
    sqlNote:
      'Listing is snapshot-backed (0 SQL) unless hydrateCatalogUpcomingSlots has targets, then 2 Prisma ' +
      'reads (event.findMany + eventSession.findMany) per request; source: public-catalog.dto.ts:1883-1990.',
    slotPreviewLimit: LISTING_LIMITS.upcomingSlots,
    eventLoopLag: lag,
  },
  generationSwitch,
};

if (args.out) writeJson(args.out, report);
console.log(JSON.stringify(report, null, 2));
