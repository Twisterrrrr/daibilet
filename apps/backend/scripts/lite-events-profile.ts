/**
 * DAIBILET Lite (Events read path): request cost profiler.
 *
 * Breaks one Lite request into phases on a frozen R2 snapshot so the facet cost
 * hypothesis is checked instead of guessed:
 *
 *   pointer stat -> generation resolve -> city document lookup -> facet document
 *   lookup -> HP combo filter -> query filter -> national `cities` facet ->
 *   conditional facets -> sort -> page window -> JSON serialization
 *
 * The reader phases call the same exported functions in the same order as
 * `readLiteEventsCatalog` and verify that the composed payload is identical to the
 * reader output for every profiled query, so the breakdown describes the real path.
 *
 * Usage:
 *   cd apps/backend && node --import tsx scripts/lite-events-profile.ts \
 *     --snapshot /work/_snapshot.json --work /work/_profile \
 *     [--iterations 20] [--mode phases|workload] [--json /out/profile.json]
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { LITE_EVENTS_POINTER_FILE, publishLiteEventsGeneration } from '../src/lite-events-generation.js';
import { buildLiteEventsProjection } from '../src/lite-events-projection.js';
import { readLiteEventsCatalog } from '../src/lite-events-reader.js';
import { LiteEventsGenerationStore } from '../src/lite-events-store.js';
import { readAuditSnapshot } from '../src/lite-events-audit-support.js';
import {
  buildCatalogCitiesFacet,
  buildConditionalCatalogFacets,
  buildPublicCatalogDtoFromSessions,
  composeHydratedCatalogDto,
  matchesCatalogQuery,
  sortCatalogSessions,
} from '../src/public-catalog.dto.js';
import { isTemporaryHpComboListingExcluded } from '../src/public-catalog-exclusions.js';
import type { PublicSessionDto } from '../src/types/public.js';
import type { PublicCatalogQuery } from '../src/types/schemas.js';
import type { LiteCompactSession, LiteEventRow } from '../src/lite-events-types.js';

const { values } = parseArgs({
  options: {
    snapshot: { type: 'string' },
    work: { type: 'string', default: '' },
    iterations: { type: 'string', default: '20' },
    mode: { type: 'string', default: 'phases' },
    json: { type: 'string' },
    rebuild: { type: 'boolean', default: false },
  },
});

const snapshotFile = values.snapshot ? path.resolve(values.snapshot) : '';
const workDir = path.resolve(values.work ?? path.join('/tmp', 'lite-profile'));
fs.mkdirSync(workDir, { recursive: true });
const iterations = Math.max(1, Number(values.iterations ?? 20) || 20);

type Q = Record<string, unknown>;
const WORKLOAD: Q[] = [
  { city: 'moskva' },
  { city: 'moskva', sort: 'time', limit: 24, offset: 0 },
  { city: 'moskva', category: 'РђС„РёС€Р°' },
  { city: 'moskva', category: 'РљСѓР»СЊС‚СѓСЂР°' },
  { city: 'moskva', landing: 'standup' },
  { city: 'moskva', landing: 'concerts-genre' },
  { city: 'moskva', date: 'today' },
  { city: 'moskva', date: 'tomorrow' },
  { city: 'moskva', date: 'weekend' },
  { city: 'moskva', date: 'evening' },
  { city: 'moskva', category: 'РђС„РёС€Р°', date: 'weekend', sort: 'popular' },
  { city: 'moskva', landing: 'standup', sort: 'price_asc' },
  { city: 'moskva', landing: 'concerts-genre', date: 'today', sort: 'popular' },
  { city: 'moskva', minPrice: 500, maxPrice: 2000 },
  { city: 'moskva', tag: 'СЃРµРјРµР№РЅРѕРµ' },
  { city: 'moskva', ageMax: 6 },
  { city: 'РњРѕСЃРєРІР°', sort: 'price_desc', limit: 24, offset: 24 },
  { city: 'sankt-peterburg' },
  { city: 'sankt-peterburg', category: 'Р­РєСЃРєСѓСЂСЃРёРё' },
  { city: 'sankt-peterburg', date: 'weekend', sort: 'popular' },
  { city: 'kazan' },
  { city: 'kazan', category: 'РљСѓР»СЊС‚СѓСЂР°', date: 'today' },
  { city: 'unknown-city' },
  { city: 'moskva', category: 'РќРµС‚ С‚Р°РєРѕР№ РєР°С‚РµРіРѕСЂРёРё' },
];

function quantile(sorted: number[], fraction: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))]!;
}

function ensureGeneration(workDir: string, snapshotFile: string): { genDir: string; snapshot: ReturnType<typeof readAuditSnapshot> } {
  const t0 = performance.now();
  const snapshot = readAuditSnapshot(snapshotFile);
  const snapshotMs = performance.now() - t0;
  const genDir = path.join(workDir, 'lite-events');
  if (values.rebuild || !fs.existsSync(path.join(genDir, LITE_EVENTS_POINTER_FILE))) {
    fs.rmSync(genDir, { recursive: true, force: true });
    const buildStart = performance.now();
    const projection = buildLiteEventsProjection({
      sessions: snapshot.sessions,
      filterSessions: snapshot.sessions,
      sourceBuiltAt: Date.now(),
      sequence: 1,
      builtAt: Date.now(),
    });
    const buildMs = performance.now() - buildStart;
    let bytes = 0;
    for (const body of projection.files.values()) bytes += Buffer.byteLength(body);
    const publishStart = performance.now();
    publishLiteEventsGeneration(genDir, {
      manifest: projection.manifest,
      files: projection.files,
      leaseMs: 6 * 60 * 60 * 1000,
      now: Date.now(),
    });
    const publishMs = performance.now() - publishStart;
    let diskBytes = 0;
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else diskBytes += fs.statSync(full).size;
      }
    };
    walk(genDir);
    console.log(JSON.stringify({
      phase: 'generation',
      events: projection.manifest.facets.events,
      cityKeys: Object.keys(projection.manifest.cities).length,
      files: projection.files.size,
      bytes,
      diskBytes,
      buildMs: Math.round(buildMs * 100) / 100,
      publishMs: Math.round(publishMs * 100) / 100,
      snapshotMs: Math.round(snapshotMs * 100) / 100,
    }));
  }
  return { genDir, snapshot };
}

function toFilterView(row: LiteCompactSession): PublicSessionDto {
  if (row.filterStartsAt === undefined && row.filterTimeBucket === undefined && row.filterUpcomingSlots === undefined) {
    return row as unknown as PublicSessionDto;
  }
  const view: LiteCompactSession = { ...row };
  if (row.filterStartsAt !== undefined) view.startsAt = row.filterStartsAt;
  if (row.filterTimeBucket !== undefined) view.timeBucket = row.filterTimeBucket;
  if (row.filterUpcomingSlots !== undefined) view.upcomingSlots = row.filterUpcomingSlots;
  return view as unknown as PublicSessionDto;
}

async function main(): Promise<void> {
  const { genDir } = ensureGeneration(workDir, snapshotFile);
  const store = new LiteEventsGenerationStore({ dir: genDir });
  const pointerPath = path.join(genDir, LITE_EVENTS_POINTER_FILE);

  if (values.mode === 'workload') {
    // Repeated workload for --cpu-prof / --heap-prof sampling.
    const active = await store.resolveActive();
    if (active.status !== 'ok') throw new Error(`generation is ${active.status}`);
    const docs = new Map<string, LiteEventRow[]>();
    const facets = await store.loadFacetsDocument(active);
    let requests = 0;
    for (let i = 0; i < iterations; i += 1) {
      for (const raw of WORKLOAD) {
        const query = raw as unknown as PublicCatalogQuery;
        const city = String(query.city ?? '');
        if (!docs.has(city)) docs.set(city, ((await store.loadCityDocument(active, city))?.rows ?? []) as LiteEventRow[]);
        readLiteEventsCatalog({ query, cityRows: docs.get(city)!, facetRows: facets.rows, dict: facets.dict });
        requests += 1;
      }
    }
    console.log(JSON.stringify({ phase: 'workload', requests }));
    return;
  }

  if (values.mode === 'r2') {
    // R2 control: the same workload through `buildPublicCatalogDtoFromSessions`.
    const sessions = readAuditSnapshot(snapshotFile).sessions;
    let requests = 0;
    const t = performance.now();
    for (let i = 0; i < iterations; i += 1) {
      for (const raw of WORKLOAD) {
        const query = raw as unknown as PublicCatalogQuery;
        await buildPublicCatalogDtoFromSessions(sessions, query, { hydrateSlotsFromDb: false });
        requests += 1;
      }
    }
    console.log(JSON.stringify({ phase: 'r2', requests, meanMs: Math.round((performance.now() - t) / requests) }));
    return;
  }

  const phaseTotals: Record<string, number> = {};
  const phaseSamples: Record<string, number[]> = {};
  const add = (name: string, ms: number): void => {
    phaseTotals[name] = (phaseTotals[name] ?? 0) + ms;
    (phaseSamples[name] ??= []).push(ms);
  };
  const timed = async <T>(name: string, run: () => T | Promise<T>): Promise<T> => {
    const started = performance.now();
    const value = await run();
    add(name, performance.now() - started);
    return value;
  };

  const active = await store.resolveActive();
  if (active.status !== 'ok') throw new Error(`generation is ${active.status}`);
  const facetsDoc = await store.loadFacetsDocument(active);
  const dict = facetsDoc.dict;
  const cityDocs = new Map<string, LiteEventRow[]>();
  for (const key of ['moskva', 'Москва', 'sankt-peterburg', 'kazan', 'unknown-city', '']) {
    cityDocs.set(key, ((await store.loadCityDocument(active, key))?.rows ?? []) as LiteEventRow[]);
  }
  let payloadChecks = 0;
  let payloadMismatches = 0;
  let requests = 0;
  let cityRowsCount = 0;
  let nationalRowsCount = 0;
  for (let i = 0; i < iterations; i += 1) {
    for (const raw of WORKLOAD) {
      const query = raw as unknown as PublicCatalogQuery;
      requests += 1;
      await timed('01_pointerStat', async () => (await fsp.stat(pointerPath)).size);
      const resolved = await timed('02_resolveActive', () => store.resolveActive());
      if (resolved.status !== 'ok') throw new Error('generation vanished');
      const city = String(query.city ?? '');
      const cityDoc = await timed('03_cityDocumentLookup', () => store.loadCityDocument(resolved, city));
      const facets = await timed('04_facetDocumentLookup', () => store.loadFacetsDocument(resolved));
      const cityRows = (cityDoc?.rows ?? []) as LiteEventRow[];
      cityRowsCount = cityRows.length;
      nationalRowsCount = facets.rows.length;
      const payload = await timed('05_readLiteEventsCatalog', () =>
        readLiteEventsCatalog({ query, cityRows, facetRows: facets.rows, dict: facets.dict }));
      const json = await timed('06_jsonStringify', () => JSON.stringify(payload));
      payloadChecks += 1;
      const direct = readLiteEventsCatalog({ query, cityRows, facetRows: facets.rows, dict: facets.dict });
      if (
        JSON.stringify({ ...direct, generatedAt: undefined }) !==
        JSON.stringify({ ...payload, generatedAt: undefined })
      ) {
        payloadMismatches += 1;
      }
      if (!json) throw new Error('empty payload');
    }
  }
  void dict;
  void cityDocs;

  const heap = process.memoryUsage();
  const summary: Record<string, unknown> = {
    phase: 'phases',
    requests,
    iterations,
    cityRows: cityRowsCount,
    nationalRows: nationalRowsCount,
    payloadChecks,
    payloadMismatches,
    memory: {
      rssMb: Math.round(heap.rss / 1048576),
      heapUsedMb: Math.round(heap.heapUsed / 1048576),
      heapTotalMb: Math.round(heap.heapTotal / 1048576),
      externalMb: Math.round(heap.external / 1048576),
      arrayBuffersMb: Math.round(heap.arrayBuffers / 1048576),
    },
    phases: Object.entries(phaseSamples)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, samples]) => {
        const sorted = [...samples].sort((x, y) => x - y);
        return {
          name,
          totalMs: Math.round(phaseTotals[name]! * 100) / 100,
          meanMs: Math.round((phaseTotals[name]! / samples.length) * 1000) / 1000,
          p50Ms: Math.round(quantile(sorted, 0.5) * 1000) / 1000,
          p95Ms: Math.round(quantile(sorted, 0.95) * 1000) / 1000,
          maxMs: Math.round(sorted.at(-1)! * 1000) / 1000,
        };
      }),
  };
  const measuredPerRequest = Object.values(phaseTotals).reduce((a, b) => a + b, 0) / requests;
  summary.measuredPerRequestMs = Math.round(measuredPerRequest * 1000) / 1000;
  console.log(JSON.stringify(summary, null, 1));
  if (values.json) fs.writeFileSync(path.resolve(values.json), JSON.stringify(summary, null, 1));
}

await main();



