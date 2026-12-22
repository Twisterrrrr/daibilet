/**
 * DAIBILET Lite (Events read path): reproducible A/B benchmark.
 *
 * Compares the R2 catalog pipeline (`buildPublicCatalogDtoFromSessions` over the
 * full session snapshot) with the Lite reader (generation store + compact city
 * documents) on one unchanged snapshot and the same clock.
 *
 * Measures separately: snapshot preparation (projection + publish), generation
 * acceptance (pointer reload + first load) and serving (waves 1/4/8/16/32),
 * generation switches, residual memory after idle, p50/p95, RSS/PSS, heap,
 * event-loop lag, full DTO reads and document parses.
 *
 * Usage:
 *   tsx scripts/lite-events-bench.ts [--snapshot <public-catalog-dto.json>]
 *     [--requests 80] [--concurrency 1,4,8,16,32] [--switches 5]
 *     [--residual 60,120] [--out <dir>] [--no-residual]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildPublicCatalogDtoFromSessions, hydrateCatalogUpcomingSlots } from '../src/public-catalog.dto.js';
import { LIST_SLOT_PREVIEW_LIMIT } from '../src/public-catalog-list-item.js';
import { publishLiteEventsGeneration } from '../src/lite-events-generation.js';
import { buildLiteEventsFixtureSessions } from '../src/lite-events-fixture.js';
import { buildLiteEventsProjection, prepareLiteEventsSessions } from '../src/lite-events-projection.js';
import { createLiteEventsCatalogService } from '../src/lite-events-service.js';
import type { PublicCatalogDto, PublicSessionDto } from '../src/types/public.js';
import type { PublicCatalogQuery } from '../src/types/schemas.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function query(partial: Partial<PublicCatalogQuery>): PublicCatalogQuery {
  return partial as PublicCatalogQuery;
}

interface MemorySample {
  rssBytes: number;
  heapUsedBytes: number;
  heapTotalBytes: number;
  externalBytes: number;
  pssBytes: number | null;
  anonymousBytes: number | null;
}

function readSmaps(): { pssBytes: number | null; anonymousBytes: number | null } {
  try {
    const raw = fs.readFileSync('/proc/self/smaps_rollup', 'utf8');
    const pss = /^Pss:\s+(\d+)/m.exec(raw)?.[1];
    const anonymous = /^Anonymous:\s+(\d+)/m.exec(raw)?.[1];
    return {
      pssBytes: pss ? Number(pss) * 1024 : null,
      anonymousBytes: anonymous ? Number(anonymous) * 1024 : null,
    };
  } catch {
    return { pssBytes: null, anonymousBytes: null };
  }
}

function sampleMemory(): MemorySample {
  const usage = process.memoryUsage();
  const smaps = readSmaps();
  return {
    rssBytes: usage.rss,
    heapUsedBytes: usage.heapUsed,
    heapTotalBytes: usage.heapTotal,
    externalBytes: usage.external,
    ...smaps,
  };
}

/** Force GC when the bench runs with `--expose-gc` (clean per-arm memory). */
function forceGc(): boolean {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (!gc) return false;
  gc();
  gc();
  return true;
}

function percentile(sorted: number[], fraction: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index]!;
}

class EventLoopMonitor {
  #baseline: ReturnType<typeof performance.eventLoopUtilization> | null = null;

  start(): void {
    this.#baseline = performance.eventLoopUtilization();
  }

  stop(): { utilizationPct: number; activeMs: number; idleMs: number } {
    const baseline = this.#baseline;
    this.#baseline = null;
    if (!baseline) return { utilizationPct: 0, activeMs: 0, idleMs: 0 };
    const delta = performance.eventLoopUtilization(baseline);
    return {
      utilizationPct: Math.round(delta.utilization * 1000) / 10,
      activeMs: Math.round(delta.active),
      idleMs: Math.round(delta.idle),
    };
  }
}

interface WaveResult {
  concurrency: number;
  requests: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  wallMs: number;
  memory: MemorySample;
  eventLoop: { utilizationPct: number; activeMs: number; idleMs: number };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function buildQueryList(count: number): PublicCatalogQuery[] {
  const cities = ['moskva', 'Москва', 'sankt-peterburg', 'kazan'];
  const categories = [undefined, 'Концерты', 'Театр', 'Экскурсии'];
  const dates = [undefined, 'today', 'tomorrow', 'weekend', 'evening'];
  const sorts = ['time', 'price', 'popular', 'price_desc', 'departing_soon', 'random'] as const;
  const queries: PublicCatalogQuery[] = [];
  for (let i = 0; i < count; i += 1) {
    const city = cities[i % cities.length]!;
    const category = categories[i % categories.length];
    const date = dates[i % dates.length];
    const sort = sorts[i % sorts.length]!;
    queries.push(query({
      city,
      ...(category ? { category } : {}),
      ...(date ? { date } : {}),
      sort,
      limit: 24,
      offset: (i % 3) * 24,
    }));
  }
  return queries;
}

async function timed<T>(run: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const started = performance.now();
  const value = await run();
  return { ms: round3(performance.now() - started), value };
}

async function runWaves(
  run: (q: PublicCatalogQuery) => Promise<unknown>,
  queries: PublicCatalogQuery[],
  concurrencies: number[],
  requests: number,
): Promise<WaveResult[]> {
  const results: WaveResult[] = [];
  for (const concurrency of concurrencies) {
    const monitor = new EventLoopMonitor();
    monitor.start();
    const latencies: number[] = [];
    let cursor = 0;
    const started = performance.now();
    await Promise.all(Array.from({ length: concurrency }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= requests) break;
        const t = performance.now();
        await run(queries[index % queries.length]!);
        latencies.push(performance.now() - t);
      }
    }));
    const wallMs = performance.now() - started;
    const eventLoop = monitor.stop();
    latencies.sort((a, b) => a - b);
    results.push({
      concurrency,
      requests,
      p50Ms: round3(percentile(latencies, 0.5)),
      p95Ms: round3(percentile(latencies, 0.95)),
      maxMs: round3(latencies.at(-1) ?? 0),
      wallMs: round3(wallMs),
      memory: sampleMemory(),
      eventLoop,
    });
    await sleep(200);
  }
  return results;
}

function normalized(payload: PublicCatalogDto): string {
  return JSON.stringify({ ...payload, generatedAt: undefined });
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      snapshot: { type: 'string' },
      requests: { type: 'string' },
      concurrency: { type: 'string' },
      switches: { type: 'string' },
      residual: { type: 'string' },
      out: { type: 'string' },
      hydrate: { type: 'boolean', default: false },
      'no-residual': { type: 'boolean', default: false },
    },
  });
  const requests = Math.max(1, Number(values.requests ?? 80) || 80);
  const concurrencies = String(values.concurrency ?? '1,4,8,16,32')
    .split(',')
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0);
  const switchCount = Math.max(0, Number(values.switches ?? 5) || 0);
  const residualSeconds = values['no-residual']
    ? []
    : String(values.residual ?? '60,120')
      .split(',')
      .map(Number)
      .filter((value) => Number.isFinite(value) && value >= 0);
  const outDir = path.resolve(values.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-lite-bench-')));

  const prepareStarted = performance.now();
  const snapshotFile = values.snapshot ? path.resolve(values.snapshot) : null;
  let sessions: PublicSessionDto[];
  if (snapshotFile) {
    const parsed = JSON.parse(fs.readFileSync(snapshotFile, 'utf8')) as { sessions?: PublicSessionDto[] };
    sessions = parsed.sessions ?? [];
  } else {
    sessions = buildLiteEventsFixtureSessions();
  }
  const loadMs = round3(performance.now() - prepareStarted);
  const hydrateStarted = performance.now();
  const snapshotSessions = sessions;
  if (values.hydrate) sessions = await prepareLiteEventsSessions(sessions);
  const hydrateMs = round3(performance.now() - hydrateStarted);

  const builtAt = Date.now();
  const projectStarted = performance.now();
  // Filter inputs stay those of the snapshot (R2 filters before hydrating).
  const projection = buildLiteEventsProjection({
    sessions,
    filterSessions: snapshotSessions,
    sequence: 1,
    sourceBuiltAt: builtAt,
    builtAt,
  });
  const buildMs = round3(performance.now() - projectStarted);
  const publishStarted = performance.now();
  const published = publishLiteEventsGeneration(outDir, {
    manifest: projection.manifest,
    files: projection.files,
    leaseMs: 60 * 60 * 1000,
    now: builtAt,
  });
  const publishMs = round3(performance.now() - publishStarted);
  const filesBytes = [...projection.files.values()].reduce((sum, body) => sum + Buffer.byteLength(body), 0);
  const prepare = {
    phase: 'prepare',
    source: snapshotFile ? 'snapshot' : 'fixture',
    sessions: sessions.length,
    projectedEvents: projection.manifest.facets.events,
    cityKeys: Object.keys(projection.manifest.cities).length,
    files: projection.files.size,
    filesBytes,
    loadMs,
    hydrateMs,
    buildMs,
    publishMs,
    manifestSha256: published.ref.manifestSha256,
  };
  console.log(JSON.stringify(prepare));

  const queries = buildQueryList(Math.max(40, requests));
  let liteFallbacks = 0;
  const fallbackLegacy = async (): Promise<PublicCatalogDto> => {
    liteFallbacks += 1;
    throw new Error('lite arm must not fall back');
  };
  const liteService = createLiteEventsCatalogService({
    enabled: () => true,
    dir: outDir,
    legacy: fallbackLegacy,
    warn: () => undefined,
  });

  let parityCases = 0;
  let parityMismatches = 0;
  // R2 control: `hydrateSlotsFromDb: false` on a frozen snapshot, or the real
  // Prisma hydration applied *after* filtering when the bench hydrates.
  const r2Options = values.hydrate
    ? {
        hydrateSlotsFromDb: false,
        hydrateSlots: (rows: PublicSessionDto[]) => hydrateCatalogUpcomingSlots(rows, LIST_SLOT_PREVIEW_LIMIT),
      }
    : { hydrateSlotsFromDb: false };
  const runR2 = (current: PublicCatalogQuery) =>
    buildPublicCatalogDtoFromSessions(snapshotSessions, current, r2Options);
  for (const current of queries.slice(0, Math.min(40, queries.length))) {
    const expected = await runR2(current);
    const actual = await liteService.buildCatalog(current);
    parityCases += 1;
    if (normalized(actual) !== normalized(expected)) parityMismatches += 1;
  }
  console.log(JSON.stringify({ phase: 'parity', cases: parityCases, mismatches: parityMismatches }));

  // Arm R2 (control): the full snapshot pipeline per request, no cache.
  const r2Cold = await timed(() => runR2(queries[0]!));
  const r2Waves = await runWaves(runR2, queries, concurrencies, requests);
  const r2FullDtoReads = requests * concurrencies.length + 1;
  console.log(JSON.stringify({
    phase: 'arm',
    arm: 'r2',
    coldMs: r2Cold.ms,
    coldMemory: sampleMemory(),
    waves: r2Waves,
    fullDtoReads: r2FullDtoReads,
    documentParses: 0,
    sqlQueries: 0,
    note: 'in-process replay over one snapshot; no DB hydrate, no HTTP',
  }));

  // Arm Lite: fresh store over the published generation. The R2 arm's snapshot
  // array is released first so Lite memory is measured on its own (needs --expose-gc).
  sessions = [];
  const gcAvailable = forceGc();
  const liteBaselineMemory = sampleMemory();
  console.log(JSON.stringify({ phase: 'lite-baseline', gcAvailable, memory: liteBaselineMemory }));
  const liteArmService = createLiteEventsCatalogService({
    enabled: () => true,
    dir: outDir,
    legacy: fallbackLegacy,
    warn: () => undefined,
  });
  const liteCold = await timed(() => liteArmService.buildCatalog(queries[0]!));
  const liteWaves = await runWaves(
    (current) => liteArmService.buildCatalog(current),
    queries,
    concurrencies,
    requests,
  );
  const liteMetrics = liteArmService.getMetrics();
  console.log(JSON.stringify({
    phase: 'arm',
    arm: 'lite',
    coldMs: liteCold.ms,
    coldMemory: sampleMemory(),
    waves: liteWaves,
    servedLite: liteMetrics.servedLite,
    fallbacks: liteFallbacks,
    fullDtoReads: 0,
    store: liteMetrics.store,
    sqlQueries: 0,
    note: 'in-process reader over the generation directory; no DB, no HTTP',
  }));

  const switchSessions: PublicSessionDto[] = snapshotFile
    ? ((JSON.parse(fs.readFileSync(snapshotFile, 'utf8')) as { sessions?: PublicSessionDto[] }).sessions ?? [])
    : buildLiteEventsFixtureSessions();
  const switchResults: Array<{ sequence: number; publishMs: number; adoptMs: number; manifestSha256: string }> = [];
  for (let index = 1; index <= switchCount; index += 1) {
    const sequence = index + 1;
    const started = performance.now();
    const nextProjection = buildLiteEventsProjection({ sessions: switchSessions, sequence, sourceBuiltAt: Date.now(), builtAt: Date.now() });
    const nextPublished = publishLiteEventsGeneration(outDir, {
      manifest: nextProjection.manifest,
      files: nextProjection.files,
      leaseMs: 60 * 60 * 1000,
      now: Date.now(),
    });
    const publishCycleMs = round3(performance.now() - started);
    const adopt = await timed(() => liteArmService.buildCatalog(queries[index % queries.length]!));
    switchResults.push({
      sequence,
      publishMs: publishCycleMs,
      adoptMs: adopt.ms,
      manifestSha256: nextPublished.ref.manifestSha256,
    });
  }
  console.log(JSON.stringify({ phase: 'switches', switches: switchResults, store: liteArmService.getMetrics().store }));

  const residual: Array<{ idleSeconds: number; memory: MemorySample }> = [];
  let elapsedIdle = 0;
  for (const seconds of residualSeconds) {
    await sleep(Math.max(0, seconds - elapsedIdle) * 1000);
    elapsedIdle = seconds;
    residual.push({ idleSeconds: seconds, memory: sampleMemory() });
  }
  console.log(JSON.stringify({ phase: 'residual', residual }));

  const summary = {
    phase: 'summary',
    outDir,
    prepare,
    parity: { cases: parityCases, mismatches: parityMismatches },
    r2: { coldMs: r2Cold.ms, waves: r2Waves, fullDtoReads: r2FullDtoReads },
    lite: {
      coldMs: liteCold.ms,
      waves: liteWaves,
      servedLite: liteArmService.getMetrics().servedLite,
      fallbacks: liteFallbacks,
      store: liteArmService.getMetrics().store,
    },
    switches: switchResults,
    residual,
  };
  const resultFile = path.join(outDir, 'lite-events-bench-result.json');
  fs.writeFileSync(resultFile, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ phase: 'done', resultFile }));
}

await main();

