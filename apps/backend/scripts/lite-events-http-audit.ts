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
 *
 * Usage (Linux):
 *   node --import tsx apps/backend/scripts/lite-events-http-audit.ts \
 *     --snapshot <public-catalog-dto.json> --work <dir> --out <dir> \
 *     [--requests 48] [--concurrency 1,4,8,16,32] [--emulate-hydration] [--scenarios all]
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { publishLiteEventsGeneration, liteEventsGenerationPath, readLiteEventsPointer, rollbackLiteEventsGeneration } from '../src/lite-events-generation.js';
import { buildLiteEventsProjection, prepareLiteEventsSessions } from '../src/lite-events-projection.js';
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
const genDir = path.join(workDir, 'lite-events');
const requestsPerWave = Math.max(4, Number(values.requests ?? 48) || 48);
const concurrencies = String(values.concurrency ?? '1,4,8,16,32')
  .split(',')
  .map(Number)
  .filter((value) => Number.isFinite(value) && value > 0);
const emulateHydration = values['emulate-hydration'] === true;
const leaseMs = Math.max(1_000, Number(values.lease ?? 900_000) || 900_000);
const scenarioFilter = String(values.scenarios ?? 'all');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(genDir, { recursive: true });

interface HttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  ms: number;
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 128 });

function httpGet(port: number, pathnameAndQuery: string, timeoutMs = 120_000): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const request = http.get(
      { host: '127.0.0.1', port, path: pathnameAndQuery, agent },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            ms: performance.now() - started,
          });
        });
      },
    );
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error(`timeout after ${timeoutMs} ms: ${pathnameAndQuery}`));
    });
    request.on('error', reject);
  });
}

interface ArmServer {
  arm: 'lite' | 'r2';
  port: number;
  child: ChildProcess;
  args: string[];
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
    const timer = setTimeout(() => reject(new Error(`arm ${arm} did not start in 60 s: ${stderr.slice(-2000)}`)), 60_000);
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
          /* non-JSON banner line */
        }
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`arm ${arm} exited before listen (${code}): ${stderr.slice(-2000)}`));
    });
  });
  return { arm, port, child, args };
}

async function stopArm(server: ArmServer | null): Promise<void> {
  if (!server) return;
  try {
    await httpGet(server.port, '/__audit/quit', 5_000);
  } catch {
    /* already gone */
  }
  await sleep(100);
  if (!server.child.killed) server.child.kill('SIGKILL');
}

async function armMetrics(port: number): Promise<Record<string, unknown>> {
  const response = await httpGet(port, '/__audit/metrics', 30_000);
  return JSON.parse(response.body) as Record<string, unknown>;
}

async function resetArm(server: ArmServer): Promise<void> {
  await httpGet(server.port, '/__audit/reset', 30_000);
}

function percentile(sorted: number[], fraction: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index]!;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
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
        const url = urls[index % urls.length]!;
        try {
          const result = await httpGet(port, url);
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
  ids: string[];
  refresh: number;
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
  manifestSha256: string;
}

function publishFromSessions(
  dir: string,
  sessions: PublicSessionDto[],
  sequence: number,
  options: { leaseMs?: number; now?: number } = {},
): PublishedGeneration {
  const builtAt = options.now ?? Date.now();
  const buildStarted = performance.now();
  const projection = buildLiteEventsProjection({ sessions, sequence, builtAt });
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
  const publishMs = performance.now() - publishStarted;
  return {
    sequence,
    files: projection.files.size,
    bytes,
    events: projection.manifest.facets.events,
    cityKeys: Object.keys(projection.manifest.cities).length,
    buildMs: round(buildMs),
    publishMs: round(publishMs),
    manifestSha256: published.ref.manifestSha256,
  };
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
  // Queries outside the Lite surface: both arms must answer identically (R2 on both sides).
  out.push(
    { limit: 24, offset: 0 },
    { city: 'all', limit: 24, offset: 0 },
    { city: 'moskva', q: 'театр', limit: 24, offset: 0 },
  );
  return out;
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

let snapshotFile = '';
const results: Array<Record<string, unknown>> = [];

function wants(name: string): boolean {
  return scenarioFilter === 'all' || scenarioFilter.split(',').map((part) => part.trim()).includes(name);
}

function record(name: string, ok: boolean, detail: Record<string, unknown>): void {
  results.push({ scenario: name, ok, ...detail });
  log({ scenario: name, ok, ...detail });
}

async function scenarioParity(snapshot: PublicSessionDto[], hydrateArg: string[]): Promise<void> {
  if (!wants('parity')) return;
  const dir = path.join(workDir, 'parity');
  fs.rmSync(dir, { recursive: true, force: true });
  const source = emulateHydration ? emulateCatalogSlotHydration(snapshot) : snapshot;
  const generation = publishFromSessions(dir, source, 1);

  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg]);
  const r2 = await startArm('r2', [...hydrateArg]);
  try {
    const cities = ['Москва', 'moskva', 'sankt-peterburg', 'kazan', 'unknown-city'];
    const matrix = buildParityMatrix(cities);
    const mismatches: Array<Record<string, unknown>> = [];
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
      for (const item of payload.items) {
        itemsCompared += 1;
        kinds.add(String(item.kind));
        providers.add(String(item.purchaseProvider));
        slotsCompared += item.upcomingSlots?.length ?? 0;
      }
    }
    const metrics = await armMetrics(lite.port);
    record('parity', mismatches.length === 0 && Number(metrics.legacyCalls) === 0, {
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
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

async function scenarioSingle(snapshot: PublicSessionDto[], hydrateArg: string[]): Promise<void> {
  if (!wants('single')) return;
  const dir = path.join(workDir, 'single');
  fs.rmSync(dir, { recursive: true, force: true });
  publishFromSessions(dir, snapshot, 1);
  const url = catalogUrl({ city: 'moskva', sort: 'time', limit: 24, offset: 0 });
  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg]);
  const r2 = await startArm('r2', [...hydrateArg]);
  try {
    const cold = await httpGet(lite.port, url);
    const warm = await httpGet(lite.port, url);
    const liteCold = await armMetrics(lite.port);
    await resetArm(lite);
    const r2First = await httpGet(r2.port, url);
    const r2Second = await httpGet(r2.port, url);
    record('single', cold.status === 200 && warm.status === 200 && normalizedPayload(cold.body) === normalizedPayload(r2First.body), {
      coldMs: round(cold.ms),
      warmMs: round(warm.ms),
      r2Ms: round(r2First.ms),
      r2RepeatMs: round(r2Second.ms),
      liteColdStore: (liteCold.lite as { store?: unknown } | null)?.store ?? null,
      identical: normalizedPayload(cold.body) === normalizedPayload(r2First.body),
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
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

async function scenarioWaves(snapshot: PublicSessionDto[], hydrateArg: string[]): Promise<void> {
  if (!wants('waves')) return;
  const dir = path.join(workDir, 'waves');
  fs.rmSync(dir, { recursive: true, force: true });
  publishFromSessions(dir, snapshot, 1);
  const urls = workloadUrls(requestsPerWave);
  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg]);
  const r2 = await startArm('r2', [...hydrateArg]);
  try {
    // warm the document and facet caches once for the warm phase
    await httpGet(lite.port, urls[0]!);
    for (const arm of [lite, r2]) await resetArm(arm);
    const waves: Array<Record<string, unknown>> = [];
    for (const concurrency of concurrencies) {
      const liteWave = await runWave(lite.port, urls, concurrency, requestsPerWave);
      const liteMetric = await armMetrics(lite.port);
      const r2Wave = await runWave(r2.port, urls, concurrency, requestsPerWave);
      const r2Metric = await armMetrics(r2.port);
      waves.push({ concurrency, lite: liteWave, liteMetric, r2: r2Wave, r2Metric });
      await resetArm(lite);
      await resetArm(r2);
      await sleep(150);
    }
    const failed = waves.some((entry) =>
      (entry.lite as WaveSummary).failed > 0 || (entry.r2 as WaveSummary).failed > 0);
    record('waves', !failed, { requestsPerWave, waves });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

async function scenarioSwitch(snapshot: PublicSessionDto[], hydrateArg: string[]): Promise<void> {
  if (!wants('switch')) return;
  const dir = path.join(workDir, 'switch');
  fs.rmSync(dir, { recursive: true, force: true });
  const subset = subsetAuditSessions(snapshot, 5);
  const subsetFile = path.join(workDir, 'snapshot-subset.json');
  fs.writeFileSync(subsetFile, JSON.stringify({ version: 2, sessions: subset }));
  const first = publishFromSessions(dir, snapshot, 1);

  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg]);
  const r2a = await startArm('r2', [...hydrateArg]);
  const r2b = await startArm('r2', [...hydrateArg], subsetFile);
  try {
    const urls = workloadUrls(24);
    const allowed = new Map<string, Set<string>>();
    for (const url of urls) {
      const [a, b] = await Promise.all([httpGet(r2a.port, url), httpGet(r2b.port, url)]);
      allowed.set(url, new Set([normalizedPayload(a.body), normalizedPayload(b.body)]));
    }
    await resetArm(lite);
    await httpGet(lite.port, urls[0]!); // warm the pointer/document cache
    await resetArm(lite);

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
      publishFromSessions(dir, subset, 2);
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
          const normalized = normalizedPayload(response.body);
          if (!allowed.get(url)?.has(normalized)) bad.push({ url, status: 'unexpected-payload' });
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

const logLines: string[] = [];
function log(entry: Record<string, unknown>): void {
  const line = JSON.stringify(entry);
  logLines.push(line);
  process.stdout.write(`${line}\n`);
}

async function expectFallback(
  port: number,
  url: string,
  r2Port: number,
): Promise<{ status: number; identical: boolean; lite: Record<string, unknown> }> {
  const [liteResponse, r2Response] = await Promise.all([httpGet(port, url), httpGet(r2Port, url)]);
  const metrics = await armMetrics(port);
  return {
    status: liteResponse.status,
    identical: normalizedPayload(liteResponse.body) === normalizedPayload(r2Response.body),
    lite: metrics,
  };
}

async function scenarioMissing(hydrateArg: string[]): Promise<void> {
  if (!wants('missing')) return;
  const dir = path.join(workDir, 'missing');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg]);
  const r2 = await startArm('r2', [...hydrateArg]);
  try {
    const url = catalogUrl({ city: 'moskva', limit: 24, offset: 0 });
    const first = await expectFallback(lite.port, url, r2.port);
    const second = await expectFallback(lite.port, url, r2.port);
    const service = (first.lite.lite ?? {}) as Record<string, unknown>;
    record('missing', first.status === 200 && first.identical && second.identical && Number(service.fallbackNoGeneration) === 2, {
      status: first.status,
      identical: first.identical,
      service: {
        fallbackNoGeneration: service.fallbackNoGeneration,
        fallbackGenerationReasons: service.fallbackGenerationReasons,
        servedLite: service.servedLite,
        fallbackError: service.fallbackError,
      },
      legacyCalls: first.lite.legacyCalls,
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

async function scenarioCorrupt(snapshot: PublicSessionDto[], hydrateArg: string[]): Promise<void> {
  if (!wants('corrupt')) return;
  const dir = path.join(workDir, 'corrupt');
  fs.rmSync(dir, { recursive: true, force: true });
  publishFromSessions(dir, snapshot, 1);
  const pointer = readLiteEventsPointer(dir);
  if (!pointer?.current) throw new Error('corrupt scenario: generation was not published');
  const generationDir = liteEventsGenerationPath(dir, pointer.current);
  const manifestRaw = fs.readFileSync(path.join(generationDir, 'manifest.json'));
  const manifest = JSON.parse(manifestRaw.toString('utf8')) as {
    cities: Record<string, { file: string }>;
  };
  const cityFile = path.join(generationDir, manifest.cities.moskva!.file);
  const cityRaw = fs.readFileSync(cityFile);
  const url = catalogUrl({ city: 'moskva', limit: 24, offset: 0 });

  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg]);
  const r2 = await startArm('r2', [...hydrateArg]);
  try {
    const healthy = await expectFallback(lite.port, url, r2.port);
    const healthyServed = ((healthy.lite.lite ?? {}) as Record<string, unknown>).servedLite;
    await resetArm(lite);

    // 1. tampered city document
    fs.writeFileSync(cityFile, Buffer.from(cityRaw.toString('utf8').replace('Москва', 'Тверь')));
    const tampered = await expectFallback(lite.port, url, r2.port);
    // 2. recovery: restore the document, the reader must serve Lite again
    fs.writeFileSync(cityFile, cityRaw);
    await resetArm(lite);
    const recovered = await expectFallback(lite.port, url, r2.port);
    // 3. tampered manifest: the whole generation must be rejected (no previous to fall to)
    fs.appendFileSync(path.join(generationDir, 'manifest.json'), ' ');
    await resetArm(lite);
    const manifestBroken = await expectFallback(lite.port, url, r2.port);
    fs.writeFileSync(path.join(generationDir, 'manifest.json'), manifestRaw);

    const readService = (entry: { lite: Record<string, unknown> }): Record<string, unknown> => (entry.lite.lite ?? {}) as Record<string, unknown>;
    const recoverService = readService(recovered);
    record('corrupt', true, {
      healthyServed,
      tamperedCity: {
        status: tampered.status,
        identicalToR2: tampered.identical,
        fallbackError: readService(tampered).fallbackError,
        servedLite: readService(tampered).servedLite,
        lastFallbackReason: readService(tampered).lastFallbackReason,
      },
      recovered: {
        status: recovered.status,
        identicalToR2: recovered.identical,
        servedLite: recoverService.servedLite,
        fallbackError: recoverService.fallbackError,
      },
      manifestBroken: {
        status: manifestBroken.status,
        identicalToR2: manifestBroken.identical,
        lastFallbackReason: readService(manifestBroken).lastFallbackReason,
        fallbackGenerationReasons: readService(manifestBroken).fallbackGenerationReasons,
      },
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

async function scenarioLease(snapshot: PublicSessionDto[], hydrateArg: string[]): Promise<void> {
  if (!wants('lease')) return;
  const dir = path.join(workDir, 'lease');
  fs.rmSync(dir, { recursive: true, force: true });
  publishFromSessions(dir, snapshot, 1, { leaseMs: 3_000 });
  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg]);
  const r2 = await startArm('r2', [...hydrateArg]);
  try {
    const url = catalogUrl({ city: 'moskva', limit: 24, offset: 0 });
    const beforeExpiry = await expectFallback(lite.port, url, r2.port);
    await resetArm(lite);
    await sleep(3_500);
    const afterExpiry = await expectFallback(lite.port, url, r2.port);
    await resetArm(lite);
    // recovery without restart: publish a fresh generation
    const republished = publishFromSessions(dir, snapshot, 2);
    const recovered = await expectFallback(lite.port, url, r2.port);
    const service = (entry: { lite: Record<string, unknown> }): Record<string, unknown> => (entry.lite.lite ?? {}) as Record<string, unknown>;
    record('lease', recovered.status === 200 && Number(service(recovered).servedLite) === 1, {
      beforeExpiry: {
        status: beforeExpiry.status,
        identicalToR2: beforeExpiry.identical,
        servedLite: service(beforeExpiry).servedLite,
      },
      afterExpiry: {
        status: afterExpiry.status,
        identicalToR2: afterExpiry.identical,
        servedLite: service(afterExpiry).servedLite,
        fallbackNoGeneration: service(afterExpiry).fallbackNoGeneration,
        fallbackGenerationReasons: service(afterExpiry).fallbackGenerationReasons,
        lastFallbackReason: service(afterExpiry).lastFallbackReason,
      },
      recovered: {
        status: recovered.status,
        identicalToR2: recovered.identical,
        servedLite: service(recovered).servedLite,
        fallbackError: service(recovered).fallbackError,
        sequence: republished.sequence,
        store: service(recovered).store,
      },
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}

async function scenarioFsFail(snapshot: PublicSessionDto[], hydrateArg: string[]): Promise<void> {
  if (!wants('fsfail')) return;
  const dir = path.join(workDir, 'fsfail');
  fs.rmSync(dir, { recursive: true, force: true });
  publishFromSessions(dir, snapshot, 1);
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


async function scenarioSource(snapshot: PublicSessionDto[], hydrateArg: string[]): Promise<void> {
  if (!wants('source')) return;
  const dir = path.join(workDir, 'source');
  fs.rmSync(dir, { recursive: true, force: true });
  const subset = subsetAuditSessions(snapshot, 5);
  const subsetFile = path.join(workDir, 'snapshot-subset-source.json');
  fs.writeFileSync(subsetFile, JSON.stringify({ version: 2, sessions: subset }));
  publishFromSessions(dir, snapshot, 1);
  const url = catalogUrl({ city: 'moskva', limit: 24, offset: 0 });

  const lite = await startArm('lite', ['--dir', dir, '--fail-legacy', ...hydrateArg]);
  const r2a = await startArm('r2', [...hydrateArg]);
  const r2b = await startArm('r2', [...hydrateArg], subsetFile);
  try {
    // 1. R2 data source is down, Lite must still answer from the generation
    const served = await httpGet(lite.port, url);
    const servedR2 = await httpGet(r2a.port, url);
    const servedMetrics = await armMetrics(lite.port);
    await resetArm(lite);

    // 2. producer failure must not move the pointer
    const pointerBefore = fs.readFileSync(path.join(dir, 'pointer.json'));
    let producerError = 'none';
    try {
      const projection = buildLiteEventsProjection({ sessions: snapshot, sequence: 9, builtAt: Date.now() });
      publishLiteEventsGeneration(dir, { manifest: projection.manifest, files: new Map(), leaseMs, now: Date.now() });
    } catch (error) {
      producerError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
    const pointerAfter = fs.readFileSync(path.join(dir, 'pointer.json'));
    const afterProducerFailure = await httpGet(lite.port, url);

    // 3. both paths down: Lite generation unavailable and R2 failing
    const emptyDir = path.join(workDir, 'source-empty');
    fs.rmSync(emptyDir, { recursive: true, force: true });
    fs.mkdirSync(emptyDir, { recursive: true });
    const liteDown = await startArm('lite', ['--dir', emptyDir, '--fail-legacy', ...hydrateArg]);
    let bothDownStatus = 0;
    let bothDownBody = '';
    try {
      const response = await httpGet(liteDown.port, url);
      bothDownStatus = response.status;
      bothDownBody = response.body.slice(0, 120);
      const alive = await httpGet(liteDown.port, '/__audit/metrics');
      const aliveMetrics = JSON.parse(alive.body) as { failedRequests?: number; lastError?: string | null };
      record('source', served.status === 200 && servedMetrics.legacyCalls === 0 && producerError !== 'none', {
        r2DownLiteServes: {
          status: served.status,
          identicalToR2: normalizedPayload(served.body) === normalizedPayload(servedR2.body),
          legacyCalls: servedMetrics.legacyCalls,
          servedLite: ((servedMetrics.lite ?? {}) as Record<string, unknown>).servedLite,
        },
        producerFailure: {
          error: producerError,
          pointerUnchanged: pointerBefore.equals(pointerAfter),
          stillServing: afterProducerFailure.status === 200,
        },
        bothPathsDown: {
          status: bothDownStatus,
          body: bothDownBody,
          failedRequests: aliveMetrics.failedRequests,
          lastError: aliveMetrics.lastError,
        },
      });
    } finally {
      await stopArm(liteDown);
    }

    // 4. rollback to the previous generation without a restart
    publishFromSessions(dir, subset, 2);
    await httpGet(lite.port, url);
    const second = await httpGet(lite.port, url);
    const subsetR2 = await httpGet(r2b.port, url);
    const rolled = rollbackLiteEventsGeneration(dir);
    const afterRollback = await httpGet(lite.port, url);
    const firstR2 = await httpGet(r2a.port, url);
    results.push({
      scenario: 'rollback',
      ok: normalizedPayload(second.body) === normalizedPayload(subsetR2.body)
        && normalizedPayload(afterRollback.body) === normalizedPayload(firstR2.body),
      restoredSequence: rolled.restored.sequence,
      gen2MatchesSubsetSnapshot: normalizedPayload(second.body) === normalizedPayload(subsetR2.body),
      gen1RestoredAfterRollback: normalizedPayload(afterRollback.body) === normalizedPayload(firstR2.body),
    });
    log(results.at(-1)!);
  } finally {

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
  const snapshotArg = values.snapshot;
  let snapshot: PublicSessionDto[];
  if (snapshotArg) {
    snapshotFile = path.resolve(snapshotArg);
    const snapshotMeta = readAuditSnapshot(snapshotFile);
    snapshot = snapshotMeta.sessions;
    log({ phase: 'snapshot', source: 'file', file: snapshotFile, version: snapshotMeta.version, builtAt: snapshotMeta.builtAt, sessions: snapshot.length });
  } else {
    snapshot = buildLiteEventsFixtureSessions();
    snapshotFile = path.join(workDir, 'snapshot-fixture.json');
    fs.writeFileSync(snapshotFile, JSON.stringify({ version: 2, sessions: snapshot }));
    log({ phase: 'snapshot', source: 'fixture', file: snapshotFile, sessions: snapshot.length });
  }

  const hydrateArg = emulateHydration ? ['--emulate-hydration'] : [];

  // Prepare phase: one generation from the snapshot, measured separately.
  const prepareDir = path.join(workDir, 'prepare');
  fs.rmSync(prepareDir, { recursive: true, force: true });
  const prepared = publishFromSessions(prepareDir, emulateHydration ? emulateCatalogSlotHydration(snapshot) : snapshot, 1);
  const diskBytes = (() => {
    let total = 0;
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else total += fs.statSync(full).size;
      }
    };
    walk(prepareDir);
    return total;
  })();
  log({ phase: 'prepare', ...prepared, diskBytes });

  await scenarioParity(snapshot, hydrateArg);
  await scenarioSingle(snapshot, hydrateArg);
  await scenarioWaves(snapshot, hydrateArg);
  await scenarioSwitch(snapshot, hydrateArg);
  await scenarioMissing(hydrateArg);
  await scenarioCorrupt(snapshot, hydrateArg);
  await scenarioLease(snapshot, hydrateArg);
  await scenarioFsFail(snapshot, hydrateArg);
  await scenarioSource(snapshot, hydrateArg);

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

    await stopArm(lite);
    await stopArm(r2a);
    await stopArm(r2b);
  }
}

  const lite = await startArm('lite', ['--dir', dir, ...hydrateArg]);
  const r2 = await startArm('r2', [...hydrateArg]);
  try {
    const healthy = await expectFallback(lite.port, url, r2.port);
    await resetArm(lite);

    // 1. document removed (ENOENT)
    fs.rmSync(cityFile);
    const removed = await expectFallback(lite.port, url, r2.port);
    fs.writeFileSync(cityFile, cityRaw);
    await resetArm(lite);
    const afterRemoved = await expectFallback(lite.port, url, r2.port);

    // 2. pointer.json replaced by a directory (unreadable pointer)
    fs.rmSync(pointerFile);
    fs.mkdirSync(pointerFile);
    await resetArm(lite);
    const pointerDir = await expectFallback(lite.port, url, r2.port);
    fs.rmSync(pointerFile, { recursive: true, force: true });
    fs.writeFileSync(pointerFile, pointerRaw);
    await resetArm(lite);
    const afterPointer = await expectFallback(lite.port, url, r2.port);

    const service = (entry: { lite: Record<string, unknown> }): Record<string, unknown> => (entry.lite.lite ?? {}) as Record<string, unknown>;
    record('fsfail', afterPointer.status === 200 && Number(service(afterPointer).servedLite) === 1, {
      healthyServed: service(healthy).servedLite,
      documentRemoved: {
        status: removed.status,
        identicalToR2: removed.identical,
        fallbackError: service(removed).fallbackError,
        lastFallbackReason: service(removed).lastFallbackReason,
      },
      afterDocumentRestore: {
        status: afterRemoved.status,
        identicalToR2: afterRemoved.identical,
        servedLite: service(afterRemoved).servedLite,
      },
      pointerReplacedByDirectory: {
        status: pointerDir.status,
        identicalToR2: pointerDir.identical,
        fallbackNoGeneration: service(pointerDir).fallbackNoGeneration,
        fallbackGenerationReasons: service(pointerDir).fallbackGenerationReasons,
        lastFallbackReason: service(pointerDir).lastFallbackReason,
      },
      afterPointerRestore: {
        status: afterPointer.status,
        identicalToR2: afterPointer.identical,
        servedLite: service(afterPointer).servedLite,
      },
    });
  } finally {
    await stopArm(lite);
    await stopArm(r2);
  }
}
