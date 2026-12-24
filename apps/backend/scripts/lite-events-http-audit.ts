/**
 * DAIBILET Lite (Events read path): cross-cutting HTTP audit driver.
 *
 * Audit harness only (never imported by the server). It publishes generations
 * from a frozen R2 snapshot, starts one HTTP audit server per arm
 * (`lite-events-http-server.ts`, production route handler over a real socket),
 * then runs the acceptance matrix over HTTP:
 *
 *   parity      Lite vs R2 JSON (items, slots, providers, sorts, filters, paging, facets)
 *   single      one cold request, then one warm request
 *   waves       4/8/16/32 parallel clients, cold and warm
 *   switch      generation swap while requests are in flight
 *   missing     no generation -> R2 fallback, HTTP 200
 *   corrupt     tampered city document / manifest -> R2 fallback, then recovery
 *   lease       expired lease -> R2 fallback, then recovery without restart
 *   fsfail      removed document, pointer.json replaced by a directory -> fallback, recovery
 *   source      R2 data source fails while Lite serves; producer failure keeps the pointer
 *   rollback    pointer rolled back to the previous generation without a restart
 *
 * Usage (Linux):
 *   cd apps/backend && node --import tsx scripts/lite-events-http-audit.ts \
 *     --snapshot <public-catalog-dto.json> --work <dir> --out <dir> \
 *     [--requests 48] [--concurrency 1,4,8,16,32] [--emulate-hydration] \
 *     [--scenarios all] [--lease 900000]
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  liteEventsGenerationPath,
  publishLiteEventsGeneration,
  readLiteEventsPointer,
  rollbackLiteEventsGeneration,
} from '../src/lite-events-generation.js';
import { buildLiteEventsProjection } from '../src/lite-events-projection.js';
import {
  emulateCatalogSlotHydration,
  readAuditSnapshot,
  subsetAuditSessions,
} from '../src/lite-events-audit-support.js';
import { buildLiteEventsFixtureSessions } from '../src/lite-events-fixture.js';
import type { PublicCatalogDto, PublicSessionDto } from '../src/types/public.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(here, 'lite-events-http-server.ts');

const { values } = parseArgs({
  options: {
    snapshot: { type: 'string' },
    work: { type: 'string' },
    out: { type: 'string' },
    requests: { type: 'string', default: '48' },
    concurrency: { type: 'string', default: '1,4,8,16,32' },
    scenarios: { type: 'string', default: 'all' },
    'emulate-hydration': { type: 'boolean', default: false },
    lease: { type: 'string', default: '900000' },
  },
});

const workDir = path.resolve(values.work ?? fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-lite-audit-')));
const outDir = path.resolve(values.out ?? path.join(workDir, 'report'));
const requestsPerWave = Math.max(4, Number(values.requests ?? 48) || 48);
const concurrencies = String(values.concurrency ?? '1,4,8,16,32')
  .split(',')
  .map(Number)
  .filter((value) => Number.isFinite(value) && value > 0);
const emulateHydration = values['emulate-hydration'] === true;
const leaseMs = Math.max(1_000, Number(values.lease ?? 900_000) || 900_000);
const scenarioFilter = String(values.scenarios ?? 'all');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(workDir, { recursive: true });

const logLines: string[] = [];
const results: Array<Record<string, unknown>> = [];
let snapshotFile = '';

function log(entry: Record<string, unknown>): void {
  const line = JSON.stringify(entry);
  logLines.push(line);
  process.stdout.write(`${line}\n`);
}

function wants(name: string): boolean {
  return scenarioFilter === 'all' || scenarioFilter.split(',').map((part) => part.trim()).includes(name);
}

function record(name: string, ok: boolean, detail: Record<string, unknown>): void {
  const entry = { scenario: name, ok, ...detail };
  results.push(entry);
  log(entry);
}


function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function percentile(sorted: number[], fraction: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index]!;
}

// ---------------------------------------------------------------------------
// HTTP + arm process helpers
// ---------------------------------------------------------------------------

interface HttpResult {
  status: number;
  body: string;
  ms: number;
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 128 });

function httpGet(port: number, pathnameAndQuery: string, timeoutMs = 120_000, retries = 2): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const attempt = (remaining: number): void => {
      const started = performance.now();
      const request = http.get({ host: '127.0.0.1', port, path: pathnameAndQuery, agent }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            ms: performance.now() - started,
          });
        });
      });
      request.setTimeout(timeoutMs, () => request.destroy(new Error(`timeout ${timeoutMs} ms: ${pathnameAndQuery}`)));
      request.on('error', (error: NodeJS.ErrnoException) => {
        // A keep-alive socket can be closed by the peer between requests; retry once.
        const staleSocket = error.code === 'ECONNRESET' || /socket hang up/i.test(error.message);
        if (staleSocket && remaining > 0) attempt(remaining - 1);
        else reject(error);
      });
    };
    attempt(retries);
  });
}

interface ArmServer {
  arm: 'lite' | 'r2';
  port: number;
  child: ChildProcess;
  stopping?: boolean;
}

async function startArm(arm: 'lite' | 'r2', args: string[], snapshotPath = snapshotFile): Promise<ArmServer> {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', SERVER_SCRIPT, '--arm', arm, '--snapshot', snapshotPath, '--port', '0', ...args],
    { cwd: path.resolve(here, '..'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } },
  );
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  const port = await new Promise<number>((resolve, reject) => {
    let buffered = '';
    const timer = setTimeout(
      () => reject(new Error(`arm ${arm} did not start in 120 s: ${stderr.slice(-2000)}`)),
      120_000,
    );
    child.stdout?.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as { event?: string; port?: number };
          if (parsed.event === 'audit-server-ready' && parsed.port) {
            clearTimeout(timer);
            resolve(parsed.port);
          }
        } catch {
          /* banner line */
        }
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`arm ${arm} exited before listen (${code}): ${stderr.slice(-2000)}`));
    });
  });
  const server: ArmServer = { arm, port, child };
  child.on('exit', (code, signal) => {
    if (server.stopping) return;
    log({ phase: 'arm-exit', arm, code, signal, stderrTail: stderr.slice(-800) });
  });
  return server;
}

async function stopArm(server: ArmServer | null): Promise<void> {
  if (!server) return;
  server.stopping = true;
  try {
    await httpGet(server.port, '/__audit/quit', 5_000, 0);
  } catch {
    /* already gone */
  }
  await sleep(80);
  if (!server.child.killed) server.child.kill('SIGKILL');
}

async function armMetrics(port: number): Promise<Record<string, unknown>> {
  const response = await httpGet(port, '/__audit/metrics', 30_000);
  return JSON.parse(response.body) as Record<string, unknown>;
}

async function resetArm(port: number): Promise<void> {
  await httpGet(port, '/__audit/reset', 30_000);
}

// ---------------------------------------------------------------------------
// Snapshot, generations, query matrix
// ---------------------------------------------------------------------------

type QueryPartial = Partial<{
  city: string;
  category: string;
  tag: string;
  landing: string;
  excludeLanding: string[];
  destination: string;
  date: string;
  sort: string;
  limit: number;
  offset: number;
  page: number;
  minPrice: number;
  maxPrice: number;
  priceMax: number;
  ageMax: number;
  q: string;
}>;

function catalogUrl(query: QueryPartial): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) for (const item of value) params.append(key, String(item));
    else params.set(key, String(value));
  }
  return `/api/public/events?${params.toString()}`;
}

function normalizedPayload(body: string): string {
  const parsed = JSON.parse(body) as PublicCatalogDto;
  return JSON.stringify({ ...parsed, generatedAt: undefined });
}

interface PublishedGeneration {
  sequence: number;
  files: number;
  bytes: number;
  events: number;
  cityKeys: number;
  buildMs: number;
  publishMs: number;
  pruned: number;
  manifestSha256: string;
}

function publishFromSessions(
  dir: string,
  sessions: PublicSessionDto[],
  sequence: number,
  options: {
    leaseMs?: number;
    now?: number;
    filterSessions?: PublicSessionDto[];
    /** Overrides the source timestamp (defaults to `builtAt`); used to fake an old snapshot. */
    sourceBuiltAt?: number;
  } = {},
): PublishedGeneration {
  const builtAt = options.now ?? Date.now();
  const buildStarted = performance.now();
  const projection = buildLiteEventsProjection({
    sessions,
    ...(options.filterSessions ? { filterSessions: options.filterSessions } : {}),
    sequence,
    sourceBuiltAt: options.sourceBuiltAt ?? builtAt,
    builtAt,
  });
  const buildMs = performance.now() - buildStarted;
  let bytes = 0;
  for (const body of projection.files.values()) bytes += Buffer.byteLength(body);
  const publishStarted = performance.now();
  const published = publishLiteEventsGeneration(dir, {
    manifest: projection.manifest,
    files: projection.files,
    leaseMs: options.leaseMs ?? leaseMs,
    now: builtAt,
  });
  return {
    sequence,
    files: projection.files.size,
    bytes,
    events: projection.manifest.facets.events,
    cityKeys: Object.keys(projection.manifest.cities).length,
    buildMs: round(buildMs),
    publishMs: round(performance.now() - publishStarted),
    pruned: published.pruned.length,
    manifestSha256: published.ref.manifestSha256,
  };
}

/** Generation source: the snapshot itself, or the hydrated rows with snapshot filter inputs. */
function prepareGenerationSessions(snapshot: PublicSessionDto[]): {
  sessions: PublicSessionDto[];
  filterSessions: PublicSessionDto[];
} {
  if (!emulateHydration) return { sessions: snapshot, filterSessions: snapshot };
  return { sessions: emulateCatalogSlotHydration(snapshot), filterSessions: snapshot };
}

function buildParityMatrix(cities: string[]): QueryPartial[] {
  const out: QueryPartial[] = [];
  for (const city of cities) {
    for (const date of [undefined, 'all', 'today', 'tomorrow', 'weekend', 'evening']) {
      for (const sort of ['time', 'price', 'popular']) {
        out.push({ city, ...(date ? { date } : {}), sort, limit: 24, offset: 0 });
      }
    }
    out.push(
      { city, category: 'Концерты', limit: 24, offset: 0 },
      { city, category: 'all', limit: 24, offset: 0 },
      { city, category: 'Театр', sort: 'price_desc', limit: 12, offset: 12 },
      { city, tag: 'семейное', limit: 24, offset: 0 },
      { city, landing: 'novyj-god', limit: 24, offset: 0 },
      { city, excludeLanding: ['novyj-god'], limit: 24, offset: 0 },
      { city, destination: city === 'moskva' ? 'Москва' : 'Казань', limit: 24, offset: 0 },
      { city, minPrice: 0, maxPrice: 0, limit: 24, offset: 0 },
      { city, minPrice: 500, maxPrice: 2000, limit: 24, offset: 0 },
      { city, priceMax: 1500, limit: 24, offset: 0 },
      { city, ageMax: 6, limit: 24, offset: 0 },
      { city, page: 2, limit: 5 },
      { city, offset: 48, limit: 24 },
      { city, offset: 9999, limit: 24 },
      { city, sort: 'price_asc', limit: 48, offset: 0 },
      { city, sort: 'departing_soon', limit: 24, offset: 0 },
      { city, sort: 'random', limit: 24, offset: 0 },
      { city, sort: 'time', date: 'weekend', category: 'Экскурсии', limit: 24, offset: 0 },
    );
  }
  // Queries outside the Lite surface are delegated to the R2 path and checked
  // separately (the R2 replay cannot answer a national dump without a database).
  out.push({ city: 'moskva', q: 'театр', limit: 24, offset: 0 });
  return out;
}

function workloadUrls(count: number): string[] {
  const cities = ['moskva', 'Москва', 'sankt-peterburg', 'kazan'];
  const categories = [undefined, 'Концерты', 'Театр', 'Экскурсии'];
  const dates = [undefined, 'today', 'tomorrow', 'weekend', 'evening'];
  const sorts = ['time', 'price', 'popular', 'price_desc', 'departing_soon', 'random'];
  const urls: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const category = categories[index % categories.length];
    const date = dates[index % dates.length];
    urls.push(catalogUrl({
      city: cities[index % cities.length]!,
      ...(category ? { category } : {}),
      ...(date ? { date } : {}),
      sort: sorts[index % sorts.length]!,
      limit: 24,
      offset: (index % 3) * 24,
    }));
  }
  return urls;
}

// ---------------------------------------------------------------------------
// Scenarios: parity, single request, concurrency waves, generation switch
// ---------------------------------------------------------------------------

function hydrateArg(): string[] {
  return emulateHydration ? ['--emulate-hydration'] : [];
}

async function scenarioParity(snapshot: PublicSessionDto[]): Promise<void> {
  if (!wants('parity')) return;
  const dir = path.join(workDir, 'parity');
  fs.rmSync(dir, { recursive: true, force: true });
  const source = prepareGenerationSessions(snapshot);
  const generation = publishFromSessions(dir, source.sessions, 1, { filterSessions: source.filterSessions });

  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
  const r2 = await startArm('r2', hydrateArg());
  try {
    const matrix = buildParityMatrix(['Москва', 'moskva', 'sankt-peterburg', 'kazan', 'unknown-city']);
    const mismatches: Array<Record<string, unknown>> = [];
    const nonCatalog: Array<Record<string, unknown>> = [];
    let compared = 0;
    let itemsCompared = 0;
    let slotsCompared = 0;
    const kinds = new Set<string>();
    const providers = new Set<string>();
    for (const query of matrix) {
      const url = catalogUrl(query);
      const [liteResponse, r2Response] = await Promise.all([httpGet(lite.port, url), httpGet(r2.port, url)]);
      compared += 1;
      if (liteResponse.status !== r2Response.status) {
        mismatches.push({ query, liteStatus: liteResponse.status, r2Status: r2Response.status });
        continue;
      }
      if (normalizedPayload(liteResponse.body) !== normalizedPayload(r2Response.body)) {
        const litePayload = JSON.parse(liteResponse.body) as PublicCatalogDto;
        const r2Payload = JSON.parse(r2Response.body) as PublicCatalogDto;
        mismatches.push({
          query,
          liteTotal: litePayload.total,
          r2Total: r2Payload.total,
          liteItems: litePayload.items.length,
          r2Items: r2Payload.items.length,
        });
        continue;
      }
      const payload = JSON.parse(liteResponse.body) as PublicCatalogDto;
      if (!Array.isArray(payload.items)) {
        nonCatalog.push({ query, status: liteResponse.status, body: liteResponse.body.slice(0, 200) });
        continue;
      }
      for (const item of payload.items) {
        itemsCompared += 1;
        kinds.add(String(item.kind));
        providers.add(String(item.purchaseProvider));
        slotsCompared += item.upcomingSlots?.length ?? 0;
      }
    }
    const metrics = await armMetrics(lite.port);
    const service = (metrics.lite ?? {}) as Record<string, number>;
    // Queries outside the Lite surface must be delegated to R2 (same status as the R2 arm).
    const delegated: Array<Record<string, unknown>> = [];
    for (const query of [{ limit: 24, offset: 0 }, { city: 'all', limit: 24, offset: 0 }] as QueryPartial[]) {
      const url = catalogUrl(query);
      const [liteResponse, r2Response] = await Promise.all([httpGet(lite.port, url), httpGet(r2.port, url)]);
      delegated.push({ query, liteStatus: liteResponse.status, r2Status: r2Response.status });
    }
    const delegatedOk = delegated.every((entry) => entry.liteStatus === entry.r2Status);
    // Every legacy (R2) call must be an explicitly counted fallback: nothing is hidden.
    const accountedFallbacks =
      Number(service.fallbackUnsupportedQuery ?? 0) + Number(service.fallbackNoGeneration ?? 0) + Number(service.fallbackError ?? 0);
    record('parity', mismatches.length === 0 && nonCatalog.length === 0 && delegatedOk && Number(metrics.legacyCalls) === accountedFallbacks, {
      generation,
      emulateHydration,
      compared,
      mismatches: mismatches.length,
      firstMismatches: mismatches.slice(0, 5),
      itemsCompared,
      slotsCompared,
      kinds: [...kinds],
      providers: [...providers].filter((value) => value !== 'null'),
      legacyCalls: metrics.legacyCalls,
      accountedFallbacks,
      fallbackUnsupportedReasons: service.fallbackUnsupportedReasons,
      servedLite: service.servedLite,
      nonCatalogResponses: nonCatalog.length,
      firstNonCatalog: nonCatalog.slice(0, 3),
      delegated,
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

async function scenarioSingle(snapshot: PublicSessionDto[]): Promise<void> {
  if (!wants('single')) return;
  const dir = path.join(workDir, 'single');
  fs.rmSync(dir, { recursive: true, force: true });
  const source = prepareGenerationSessions(snapshot);
  publishFromSessions(dir, source.sessions, 1, { filterSessions: source.filterSessions });
  const url = catalogUrl({ city: 'moskva', sort: 'time', limit: 24, offset: 0 });
  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
  const r2 = await startArm('r2', hydrateArg());
  try {
    const cold = await httpGet(lite.port, url);
    const warm = await httpGet(lite.port, url);
    const liteCold = await armMetrics(lite.port);
    const r2First = await httpGet(r2.port, url);
    const r2Second = await httpGet(r2.port, url);
    record(
      'single',
      cold.status === 200 && warm.status === 200 && normalizedPayload(cold.body) === normalizedPayload(r2First.body),
      {
        coldMs: round(cold.ms),
        warmMs: round(warm.ms),
        r2Ms: round(r2First.ms),
        r2RepeatMs: round(r2Second.ms),
        liteColdStore: (liteCold.lite as { store?: unknown } | null)?.store ?? null,
        identical: normalizedPayload(cold.body) === normalizedPayload(r2First.body),
      },
    );
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

interface WaveSummary {
  concurrency: number;
  requests: number;
  ok: number;
  failed: number;
  statuses: Record<string, number>;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  wallMs: number;
  rps: number;
}

async function runWave(port: number, urls: string[], concurrency: number, total: number): Promise<WaveSummary> {
  const latencies: number[] = [];
  const statuses: Record<string, number> = {};
  let ok = 0;
  let failed = 0;
  let cursor = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= total) break;
        try {
          const result = await httpGet(port, urls[index % urls.length]!);
          latencies.push(result.ms);
          const key = String(result.status);
          statuses[key] = (statuses[key] ?? 0) + 1;
          if (result.status === 200) ok += 1;
          else failed += 1;
        } catch {
          failed += 1;
          statuses.error = (statuses.error ?? 0) + 1;
        }
      }
    }),
  );
  const wallMs = performance.now() - started;
  latencies.sort((left, right) => left - right);
  return {
    concurrency,
    requests: total,
    ok,
    failed,
    statuses,
    p50Ms: round(percentile(latencies, 0.5)),
    p95Ms: round(percentile(latencies, 0.95)),
    p99Ms: round(percentile(latencies, 0.99)),
    maxMs: round(latencies.at(-1) ?? 0),
    wallMs: round(wallMs),
    rps: round(total / (wallMs / 1000)),
  };
}

async function scenarioWaves(snapshot: PublicSessionDto[]): Promise<void> {
  if (!wants('waves')) return;
  const dir = path.join(workDir, 'waves');
  fs.rmSync(dir, { recursive: true, force: true });
  const source = prepareGenerationSessions(snapshot);
  publishFromSessions(dir, source.sessions, 1, { filterSessions: source.filterSessions });
  const urls = workloadUrls(requestsPerWave);
  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
  const r2 = await startArm('r2', hydrateArg());
  try {
    // warm the pointer/document/facet caches once, then measure the warm path
    await httpGet(lite.port, urls[0]!);
    await resetArm(lite.port);
    await resetArm(r2.port);
    const waves: Array<Record<string, unknown>> = [];
    for (const concurrency of concurrencies) {
      const liteWave = await runWave(lite.port, urls, concurrency, requestsPerWave);
      const liteMetric = await armMetrics(lite.port);
      const r2Wave = await runWave(r2.port, urls, concurrency, requestsPerWave);
      const r2Metric = await armMetrics(r2.port);
      waves.push({ concurrency, lite: liteWave, liteMetric, r2: r2Wave, r2Metric });
      await resetArm(lite.port);
      await resetArm(r2.port);
      await sleep(150);
    }
    const failed = waves.some((entry) => (entry.lite as WaveSummary).failed > 0);
    const r2Failed = waves.some((entry) => (entry.r2 as WaveSummary).failed > 0);
    record('waves', !failed, { requestsPerWave, r2Failed, waves });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

async function scenarioSwitch(snapshot: PublicSessionDto[]): Promise<void> {
  if (!wants('switch')) return;
  const dir = path.join(workDir, 'switch');
  fs.rmSync(dir, { recursive: true, force: true });
  const subset = subsetAuditSessions(snapshot, 5);
  const subsetFile = path.join(workDir, 'snapshot-subset.json');
  fs.writeFileSync(subsetFile, JSON.stringify({ version: 2, sessions: subset }));
  const source = prepareGenerationSessions(snapshot);
  const first = publishFromSessions(dir, source.sessions, 1, { filterSessions: source.filterSessions });
  const subsetSource = prepareGenerationSessions(subset);

  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
  const r2a = await startArm('r2', hydrateArg());
  const r2b = await startArm('r2', hydrateArg(), subsetFile);
  try {
    const urls = workloadUrls(24);
    const allowed = new Map<string, Set<string>>();
    for (const url of urls) {
      const [a, b] = await Promise.all([httpGet(r2a.port, url), httpGet(r2b.port, url)]);
      allowed.set(url, new Set([normalizedPayload(a.body), normalizedPayload(b.body)]));
    }
    await httpGet(lite.port, urls[0]!);
    await resetArm(lite.port);

    const total = 160;
    const latencies: number[] = [];
    const bad: Array<Record<string, unknown>> = [];
    let served = 0;
    let cursor = 0;
    let publishMs: number | null = null;
    const publishPromise = (async () => {
      // let the load ramp up, then swap the generation underneath it
      while (served < 20) await sleep(5);
      const started = performance.now();
      publishFromSessions(dir, subsetSource.sessions, 2, { filterSessions: subsetSource.filterSessions });
      publishMs = round(performance.now() - started);
    })();
    const workers = async (): Promise<void> => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= total) break;
        const url = urls[index % urls.length]!;
        try {
          const response = await httpGet(lite.port, url);
          latencies.push(response.ms);
          if (response.status !== 200) {
            bad.push({ url, status: response.status });
            continue;
          }
          if (!allowed.get(url)?.has(normalizedPayload(response.body))) bad.push({ url, status: 'unexpected-payload' });
          else served += 1;
        } catch (error) {
          bad.push({ url, error: error instanceof Error ? error.message : String(error) });
        }
      }
    };
    await Promise.all([workers(), workers(), workers(), workers(), workers(), workers(), workers(), workers()]);
    await publishPromise;
    const metrics = await armMetrics(lite.port);
    latencies.sort((left, right) => left - right);
    record('switch', bad.length === 0 && served === total, {
      first,
      publishMs,
      requests: total,
      served,
      bad: bad.slice(0, 5),
      p50Ms: round(percentile(latencies, 0.5)),
      p95Ms: round(percentile(latencies, 0.95)),
      p99Ms: round(percentile(latencies, 0.99)),
      legacyCalls: metrics.legacyCalls,
      lite: metrics.lite,
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2a);
    await stopArm(r2b);
  }
}

// ---------------------------------------------------------------------------
// Scenarios: fault injection (missing / corrupt / lease / filesystem / source)
// ---------------------------------------------------------------------------

interface FallbackRead {
  status: number;
  identical: boolean;
  service: Record<string, unknown>;
  legacyCalls: unknown;
  body: string;
}

async function readArm(port: number, url: string, r2Port: number): Promise<FallbackRead> {
  const [liteResponse, r2Response] = await Promise.all([httpGet(port, url), httpGet(r2Port, url)]);
  const metrics = await armMetrics(port);
  return {
    status: liteResponse.status,
    identical: normalizedPayload(liteResponse.body) === normalizedPayload(r2Response.body),
    service: (metrics.lite ?? {}) as Record<string, unknown>,
    legacyCalls: metrics.legacyCalls,
    body: liteResponse.body,
  };
}

async function scenarioMissing(): Promise<void> {
  if (!wants('missing')) return;
  const dir = path.join(workDir, 'missing');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
  const r2 = await startArm('r2', hydrateArg());
  try {
    const url = catalogUrl({ city: 'moskva', limit: 24, offset: 0 });
    const first = await readArm(lite.port, url, r2.port);
    const second = await readArm(lite.port, url, r2.port);
    record('missing', first.status === 200 && first.identical && second.identical, {
      status: first.status,
      identical: first.identical,
      fallbackNoGeneration: second.service.fallbackNoGeneration,
      fallbackGenerationReasons: second.service.fallbackGenerationReasons,
      servedLite: second.service.servedLite,
      legacyCalls: second.legacyCalls,
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

async function scenarioCorrupt(snapshot: PublicSessionDto[]): Promise<void> {
  if (!wants('corrupt')) return;
  const dir = path.join(workDir, 'corrupt');
  fs.rmSync(dir, { recursive: true, force: true });
  const source = prepareGenerationSessions(snapshot);
  publishFromSessions(dir, source.sessions, 1, { filterSessions: source.filterSessions });
  const pointer = readLiteEventsPointer(dir);
  if (!pointer?.current) throw new Error('corrupt scenario: generation was not published');
  const generationDir = liteEventsGenerationPath(dir, pointer.current);
  const manifestPath = path.join(generationDir, 'manifest.json');
  const manifestRaw = fs.readFileSync(manifestPath);
  const manifest = JSON.parse(manifestRaw.toString('utf8')) as { cities: Record<string, { file: string }> };
  const cityFile = path.join(generationDir, manifest.cities.moskva!.file);
  const cityRaw = fs.readFileSync(cityFile);
  const url = catalogUrl({ city: 'moskva', limit: 24, offset: 0 });

  let lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
  const r2 = await startArm('r2', hydrateArg());
  try {
    const healthy = await readArm(lite.port, url, r2.port);
    await resetArm(lite.port);

    // 1. tampered city document: fails the manifest sha check. A fresh reader
    //    process is required: an already parsed document is immutable and cached
    //    per generation (verified once at load).
    fs.writeFileSync(cityFile, Buffer.from(cityRaw.toString('utf8').replace('Москва', 'Тверь')));
    await stopArm(lite);
    lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
    const tampered = await readArm(lite.port, url, r2.port);
    // 2. recovery: restore the bytes, the same reader process serves Lite again
    fs.writeFileSync(cityFile, cityRaw);
    await resetArm(lite.port);
    const recovered = await readArm(lite.port, url, r2.port);
    // 3. tampered manifest: the whole generation is rejected (cold reader process)
    fs.appendFileSync(manifestPath, ' ');
    await stopArm(lite);
    lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
    const manifestBroken = await readArm(lite.port, url, r2.port);
    fs.writeFileSync(manifestPath, manifestRaw);
    await resetArm(lite.port);
    const manifestRecovered = await readArm(lite.port, url, r2.port);

    const corruptServed = (entry: FallbackRead): number => Number(entry.service.servedLite ?? 0);
    record(
      'corrupt',
      tampered.identical
        && Number(tampered.service.fallbackError) >= 1
        && recovered.identical
        && corruptServed(recovered) > corruptServed(tampered)
        && manifestBroken.identical
        && Number(manifestBroken.service.fallbackNoGeneration) >= 1
        && manifestRecovered.identical
        && corruptServed(manifestRecovered) > corruptServed(manifestBroken),
      {
      healthyServed: healthy.service.servedLite,
      tamperedCity: {
        status: tampered.status,
        identicalToR2: tampered.identical,
        fallbackError: tampered.service.fallbackError,
        servedLite: tampered.service.servedLite,
        lastFallbackReason: tampered.service.lastFallbackReason,
      },
      recovered: {
        status: recovered.status,
        identicalToR2: recovered.identical,
        servedLite: recovered.service.servedLite,
        fallbackError: recovered.service.fallbackError,
      },
      manifestBroken: {
        status: manifestBroken.status,
        identicalToR2: manifestBroken.identical,
        lastFallbackReason: manifestBroken.service.lastFallbackReason,
        fallbackGenerationReasons: manifestBroken.service.fallbackGenerationReasons,
      },
      manifestRecovered: {
        status: manifestRecovered.status,
        identicalToR2: manifestRecovered.identical,
        servedLite: manifestRecovered.service.servedLite,
      },
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

async function scenarioLease(snapshot: PublicSessionDto[]): Promise<void> {
  if (!wants('lease')) return;
  const dir = path.join(workDir, 'lease');
  fs.rmSync(dir, { recursive: true, force: true });
  const source = prepareGenerationSessions(snapshot);
  publishFromSessions(dir, source.sessions, 1, { filterSessions: source.filterSessions, leaseMs: 3_000 });
  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
  const r2 = await startArm('r2', hydrateArg());
  try {
    const url = catalogUrl({ city: 'moskva', limit: 24, offset: 0 });
    const beforeExpiry = await readArm(lite.port, url, r2.port);
    await resetArm(lite.port);
    await sleep(3_500);
    const afterExpiry = await readArm(lite.port, url, r2.port);
    await resetArm(lite.port);
    // recovery without a restart: publish a fresh generation
    const republished = publishFromSessions(dir, source.sessions, 2, { filterSessions: source.filterSessions });
    const recovered = await readArm(lite.port, url, r2.port);
    record('lease', recovered.status === 200 && Number(recovered.service.servedLite) === 1, {
      beforeExpiry: {
        status: beforeExpiry.status,
        identicalToR2: beforeExpiry.identical,
        servedLite: beforeExpiry.service.servedLite,
      },
      afterExpiry: {
        status: afterExpiry.status,
        identicalToR2: afterExpiry.identical,
        servedLite: afterExpiry.service.servedLite,
        fallbackNoGeneration: afterExpiry.service.fallbackNoGeneration,
        fallbackGenerationReasons: afterExpiry.service.fallbackGenerationReasons,
        lastFallbackReason: afterExpiry.service.lastFallbackReason,
      },
      recovered: {
        status: recovered.status,
        identicalToR2: recovered.identical,
        servedLite: recovered.service.servedLite,
        fallbackError: recovered.service.fallbackError,
        sequence: republished.sequence,
        store: recovered.service.store,
      },
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

async function scenarioFsFail(snapshot: PublicSessionDto[]): Promise<void> {
  if (!wants('fsfail')) return;
  const dir = path.join(workDir, 'fsfail');
  fs.rmSync(dir, { recursive: true, force: true });
  const source = prepareGenerationSessions(snapshot);
  publishFromSessions(dir, source.sessions, 1, { filterSessions: source.filterSessions });
  const pointerFile = path.join(dir, 'pointer.json');
  const pointerRaw = fs.readFileSync(pointerFile);
  const pointer = readLiteEventsPointer(dir);
  const generationDir = liteEventsGenerationPath(dir, pointer!.current!);
  const manifest = JSON.parse(fs.readFileSync(path.join(generationDir, 'manifest.json'), 'utf8')) as {
    cities: Record<string, { file: string }>;
  };
  const cityFile = path.join(generationDir, manifest.cities.moskva!.file);
  const cityRaw = fs.readFileSync(cityFile);
  const url = catalogUrl({ city: 'moskva', limit: 24, offset: 0 });

  let lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
  const r2 = await startArm('r2', hydrateArg());
  try {
    const healthy = await readArm(lite.port, url, r2.port);
    await resetArm(lite.port);

    // 1. document removed (ENOENT) — needs a cold reader process, the parsed
    //    document of a generation is cached in memory after the first load.
    fs.rmSync(cityFile);
    await stopArm(lite);
    lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
    const removed = await readArm(lite.port, url, r2.port);
    fs.writeFileSync(cityFile, cityRaw);
    await resetArm(lite.port);
    const afterRemoved = await readArm(lite.port, url, r2.port);

    // 2. pointer.json replaced by a directory (unreadable pointer): the pointer is
    //    stat-ed on every request, so the running reader sees it without a restart.
    fs.rmSync(pointerFile);
    fs.mkdirSync(pointerFile);
    await resetArm(lite.port);
    const pointerDir = await readArm(lite.port, url, r2.port);
    fs.rmSync(pointerFile, { recursive: true, force: true });
    fs.writeFileSync(pointerFile, pointerRaw);
    await resetArm(lite.port);
    const afterPointer = await readArm(lite.port, url, r2.port);

    // `servedLite` is monotonic per reader process: recovery means the counter grows
    // after the file/pointer is restored (no restart involved).
    const servedLite = (entry: FallbackRead): number => Number(entry.service.servedLite ?? 0);
    record(
      'fsfail',
      removed.identical
        && Number(removed.service.fallbackError) >= 1
        && afterRemoved.identical
        && servedLite(afterRemoved) > servedLite(removed)
        && pointerDir.identical
        && Number(pointerDir.service.fallbackNoGeneration) >= 1
        && afterPointer.identical
        && servedLite(afterPointer) > servedLite(pointerDir),
      {
      healthyServed: healthy.service.servedLite,
      documentRemoved: {
        status: removed.status,
        identicalToR2: removed.identical,
        fallbackError: removed.service.fallbackError,
        lastFallbackReason: removed.service.lastFallbackReason,
      },
      afterDocumentRestore: {
        status: afterRemoved.status,
        identicalToR2: afterRemoved.identical,
        servedLite: afterRemoved.service.servedLite,
      },
      pointerReplacedByDirectory: {
        status: pointerDir.status,
        identicalToR2: pointerDir.identical,
        fallbackNoGeneration: pointerDir.service.fallbackNoGeneration,
        fallbackGenerationReasons: pointerDir.service.fallbackGenerationReasons,
        lastFallbackReason: pointerDir.service.lastFallbackReason,
      },
      afterPointerRestore: {
        status: afterPointer.status,
        identicalToR2: afterPointer.identical,
        servedLite: afterPointer.service.servedLite,
      },
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

async function scenarioSource(snapshot: PublicSessionDto[]): Promise<void> {
  if (!wants('source')) return;
  const dir = path.join(workDir, 'source');
  fs.rmSync(dir, { recursive: true, force: true });
  const subset = subsetAuditSessions(snapshot, 5);
  const subsetFile = path.join(workDir, 'snapshot-subset-source.json');
  fs.writeFileSync(subsetFile, JSON.stringify({ version: 2, sessions: subset }));
  const source = prepareGenerationSessions(snapshot);
  publishFromSessions(dir, source.sessions, 1, { filterSessions: source.filterSessions });
  const url = catalogUrl({ city: 'moskva', limit: 24, offset: 0 });

  const lite = await startArm('lite', ['--dir', dir, '--fail-legacy', ...hydrateArg()]);
  const r2a = await startArm('r2', hydrateArg());
  const r2b = await startArm('r2', hydrateArg(), subsetFile);
  try {
    // 1. R2 data source is down: Lite must still answer from the generation
    const served = await readArm(lite.port, url, r2a.port);
    const servedMetrics = await armMetrics(lite.port);
    await resetArm(lite.port);

    // 2. producer failure must not move the pointer
    const pointerFile = path.join(dir, 'pointer.json');
    const pointerBefore = fs.readFileSync(pointerFile);
    let producerError = 'none';
    try {
      const projection = buildLiteEventsProjection({ sessions: snapshot, sequence: 9, sourceBuiltAt: Date.now(), builtAt: Date.now() });
      publishLiteEventsGeneration(dir, { manifest: projection.manifest, files: new Map(), leaseMs, now: Date.now() });
    } catch (error) {
      producerError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
    const pointerAfter = fs.readFileSync(pointerFile);
    const afterProducerFailure = await httpGet(lite.port, url);

    record('source', served.status === 200 && Number(servedMetrics.legacyCalls) === 0 && producerError !== 'none', {
      r2DownLiteServes: {
        status: served.status,
        identicalToR2Snapshot: served.identical,
        legacyCalls: servedMetrics.legacyCalls,
        servedLite: (servedMetrics.lite as Record<string, unknown> | null)?.servedLite,
      },
      producerFailure: {
        error: producerError,
        pointerUnchanged: pointerBefore.equals(pointerAfter),
        stillServing: afterProducerFailure.status === 200,
      },
    });

    // 3. rollback to the previous generation without a restart
    const subsetSource = prepareGenerationSessions(subset);
    publishFromSessions(dir, subsetSource.sessions, 2, { filterSessions: subsetSource.filterSessions });
    await httpGet(lite.port, url);
    const second = await httpGet(lite.port, url);
    const subsetR2 = await httpGet(r2b.port, url);
    const rolled = rollbackLiteEventsGeneration(dir);
    const afterRollback = await httpGet(lite.port, url);
    const firstR2 = await httpGet(r2a.port, url);
    record('rollback', normalizedPayload(afterRollback.body) === normalizedPayload(firstR2.body), {
      restoredSequence: rolled.restored.sequence,
      gen2MatchesSubsetSnapshot: normalizedPayload(second.body) === normalizedPayload(subsetR2.body),
      gen1RestoredAfterRollback: normalizedPayload(afterRollback.body) === normalizedPayload(firstR2.body),
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2a);
    await stopArm(r2b);
  }
}

async function scenarioStale(snapshot: PublicSessionDto[]): Promise<void> {
  if (!wants('stale')) return;
  const dir = path.join(workDir, 'stale');
  fs.rmSync(dir, { recursive: true, force: true });
  const source = prepareGenerationSessions(snapshot);
  const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
  // Lease still covers "now" (6 h) but the snapshot behind the generation is 2 h
  // old: the reader must reject it as stale instead of serving old catalog data.
  publishFromSessions(dir, source.sessions, 1, {
    filterSessions: source.filterSessions,
    now: twoHoursAgo,
    sourceBuiltAt: twoHoursAgo,
    leaseMs: 6 * 60 * 60 * 1000,
  });
  // Republishing the same old snapshot with a fresh lease must be refused.
  let republishRefusal = 'none';
  try {
    publishFromSessions(dir, source.sessions, 2, {
      filterSessions: source.filterSessions,
      sourceBuiltAt: twoHoursAgo,
    });
  } catch (error) {
    republishRefusal = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  }
  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg()]);
  const r2 = await startArm('r2', hydrateArg());
  try {
    const url = catalogUrl({ city: 'moskva', limit: 24, offset: 0 });
    const stale = await readArm(lite.port, url, r2.port);
    record(
      'stale',
      stale.status === 200 &&
        stale.identical &&
        Number(stale.service.fallbackNoGeneration) >= 1 &&
        stale.service.lastFallbackReason === 'generation:stale' &&
        republishRefusal !== 'none',
      {
        status: stale.status,
        identicalToR2: stale.identical,
        fallbackNoGeneration: stale.service.fallbackNoGeneration,
        fallbackGenerationReasons: stale.service.fallbackGenerationReasons,
        lastFallbackReason: stale.service.lastFallbackReason,
        servedLite: stale.service.servedLite,
        republishRefusal,
      },
    );
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function writeReport(): void {
  const summary = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    emulateHydration,
    requestsPerWave,
    concurrencies,
    leaseMs,
    workDir,
    results,
  };
  fs.writeFileSync(path.join(outDir, 'lite-events-http-audit.json'), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(outDir, 'lite-events-http-audit.ndjson'), `${logLines.join('\n')}\n`);
}

async function main(): Promise<void> {
  let snapshot: PublicSessionDto[];
  if (values.snapshot) {
    snapshotFile = path.resolve(values.snapshot);
    const meta = readAuditSnapshot(snapshotFile);
    snapshot = meta.sessions;
    log({
      phase: 'snapshot',
      source: 'file',
      file: snapshotFile,
      version: meta.version,
      builtAt: meta.builtAt,
      sessions: snapshot.length,
    });
  } else {
    snapshot = buildLiteEventsFixtureSessions();
    snapshotFile = path.join(workDir, 'snapshot-fixture.json');
    fs.writeFileSync(snapshotFile, JSON.stringify({ version: 2, sessions: snapshot }));
    log({ phase: 'snapshot', source: 'fixture', file: snapshotFile, sessions: snapshot.length });
  }

  // Prepare phase: one generation from the snapshot, measured separately.
  const prepareDir = path.join(workDir, 'prepare');
  fs.rmSync(prepareDir, { recursive: true, force: true });
  const prepareSource = prepareGenerationSessions(snapshot);
  const prepared = publishFromSessions(prepareDir, prepareSource.sessions, 1, {
    filterSessions: prepareSource.filterSessions,
  });
  let diskBytes = 0;
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else diskBytes += fs.statSync(full).size;
    }
  };
  walk(prepareDir);
  log({ phase: 'prepare', ...prepared, diskBytes });

  const scenarios: Array<[string, () => Promise<void>]> = [
    ['parity', () => scenarioParity(snapshot)],
    ['single', () => scenarioSingle(snapshot)],
    ['waves', () => scenarioWaves(snapshot)],
    ['switch', () => scenarioSwitch(snapshot)],
    ['missing', () => scenarioMissing()],
    ['corrupt', () => scenarioCorrupt(snapshot)],
    ['lease', () => scenarioLease(snapshot)],
    ['stale', () => scenarioStale(snapshot)],
    ['fsfail', () => scenarioFsFail(snapshot)],
    ['source', () => scenarioSource(snapshot)],
  ];
  for (const [name, run] of scenarios) {
    try {
      await run();
    } catch (error) {
      // A crashed arm process must be reported, not kill the whole audit.
      record(name, false, { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
    }
  }

  writeReport();
  const failed = results.filter((entry) => entry.ok === false).map((entry) => entry.scenario);
  log({
    phase: 'done',
    report: path.join(outDir, 'lite-events-http-audit.json'),
    scenarios: results.map((entry) => ({ scenario: entry.scenario, ok: entry.ok })),
    failed,
  });
  if (failed.length) process.exitCode = 1;
  agent.destroy();
}

await main();
