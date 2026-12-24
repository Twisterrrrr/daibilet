/**
 * DAIBILET Lite (Events read path): P01 HTTP benchmark, Lite vs R2.
 *
 * Both arms are separate processes behind the production catalog route handler
 * (`lite-events-http-server.ts`), same snapshot, same container, same workload.
 * Every wave is measured client-side (latency percentiles, throughput, errors) and
 * server-side (`/__audit/metrics`: PSS/RSS/heap, CPU, event loop utilization, lag
 * p95/p99/max). Repeats alternate the arm order to spread host noise.
 *
 * Scenarios (P01.3): single city, several cities, popular categories, standup and
 * concerts, excursions and river walks, filter combinations, empty results, cold
 * and warm cache, generation switch under load, parallel healthcheck.
 *
 * Usage:
 *   cd apps/backend && node --import tsx scripts/lite-events-bench-http.ts \
 *     --snapshot /work/_snapshot.json --work /work/_bench --out /out \
 *     [--requests 24] [--concurrency 1,4,8,16,32] [--repeats 3]
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { publishLiteEventsGeneration, readLiteEventsPointer, rollbackLiteEventsGeneration } from '../src/lite-events-generation.js';
import { buildLiteEventsProjection } from '../src/lite-events-projection.js';
import { readAuditSnapshot, subsetAuditSessions } from '../src/lite-events-audit-support.js';
import type { PublicSessionDto } from '../src/types/public.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER_SCRIPT = path.join(here, 'lite-events-http-server.ts');

const { values } = parseArgs({
  options: {
    snapshot: { type: 'string' },
    work: { type: 'string' },
    out: { type: 'string' },
    requests: { type: 'string', default: '24' },
    concurrency: { type: 'string', default: '1,4,8,16,32' },
    repeats: { type: 'string', default: '6' },
    lease: { type: 'string', default: '21600000' },
    residual: { type: 'string', default: '60,120' },
  },
});

const snapshotFile = values.snapshot ? path.resolve(values.snapshot) : '';
const workDir = path.resolve(values.work ?? fs.mkdtempSync(path.join(os.tmpdir(), 'lite-bench-')));
const outDir = path.resolve(values.out ?? path.join(workDir, 'report'));
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(workDir, { recursive: true });
const requestsPerWave = Math.max(4, Number(values.requests ?? 24) || 24);
const concurrencies = String(values.concurrency ?? '1,4,8,16,32')
  .split(',')
  .map(Number)
  .filter((value) => Number.isFinite(value) && value > 0);
const repeats = Math.max(1, Number(values.repeats ?? 3) || 3);
const leaseMs = Math.max(60_000, Number(values.lease ?? 21_600_000) || 21_600_000);
// Idle residual checkpoints (seconds): heap/PSS after the load has stopped. Measured
// once per arm on the last repeat so it does not multiply the whole run.
const residualSeconds = String(values.residual ?? '60,120')
  .split(',')
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isFinite(value) && value > 0);

type Q = Record<string, unknown>;

const SCENARIOS: Record<string, Q[]> = {
  'single-city': [{ city: 'moskva' }, { city: 'moskva', sort: 'time', limit: 24, offset: 0 }],
  'multi-city': [
    { city: 'moskva' },
    { city: 'sankt-peterburg' },
    { city: 'kazan' },
    { city: 'ekaterinburg' },
    { city: 'novosibirsk' },
    { city: 'Москва' },
  ],
  'popular-categories': [
    { city: 'moskva', category: 'Афиша' },
    { city: 'moskva', category: 'Культура' },
    { city: 'sankt-peterburg', category: 'Афиша' },
    { city: 'sankt-peterburg', category: 'Развлечения' },
    { city: 'kazan', category: 'Культура' },
  ],
  'standup-concerts': [
    { city: 'moskva', landing: 'standup' },
    { city: 'moskva', landing: 'concerts-genre' },
    { city: 'sankt-peterburg', landing: 'standup' },
    { city: 'sankt-peterburg', landing: 'concerts-genre' },
    { city: 'moskva', category: 'Афиша', landing: 'standup' },
  ],
  'excursions-river': [
    { city: 'moskva', category: 'Экскурсии' },
    { city: 'sankt-peterburg', category: 'Экскурсии' },
    { city: 'moskva', tag: 'Экскурсии' },
    { city: 'sankt-peterburg', category: 'Экскурсии', sort: 'popular' },
  ],
  'filter-combos': [
    { city: 'moskva', category: 'Афиша', date: 'weekend', sort: 'popular' },
    { city: 'moskva', landing: 'standup', date: 'today', sort: 'price_asc' },
    { city: 'moskva', minPrice: 500, maxPrice: 2000, date: 'tomorrow' },
    { city: 'moskva', ageMax: 6, sort: 'price_desc' },
    { city: 'sankt-peterburg', landing: 'concerts-genre', excludeLanding: ['standup'], date: 'weekend' },
    { city: 'moskva', tag: 'семейное', minPrice: 1000 },
  ],
  'empty-results': [
    { city: 'unknown-city' },
    { city: 'moskva', category: 'Нет такой категории' },
    { city: 'moskva', offset: 99999, limit: 24 },
    { city: 'sankt-peterburg', tag: 'нет-такого-тега' },
  ],
};

function url(query: Q): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) for (const item of value) params.append(key, String(item));
    else params.set(key, String(value));
  }
  return `/api/public/events?${params.toString()}`;
}

interface HttpResult { status: number; body: string; ms: number }
const agent = new http.Agent({ keepAlive: true, maxSockets: 192 });

function get(port: number, pathnameAndQuery: string, timeoutMs = 180_000): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const request = http.get({ host: '127.0.0.1', port, path: pathnameAndQuery, agent }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
        ms: performance.now() - started,
      }));
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error(`timeout: ${pathnameAndQuery}`)));
    request.on('error', reject);
  });
}

interface ArmServer { arm: 'lite' | 'r2'; port: number; child: ChildProcess; pid: number; stopping?: boolean }

const SAMPLER_SCRIPT = path.join(here, 'lite-events-bench-mem-sampler.mjs');

interface SamplerHandle {
  arm: 'lite' | 'r2';
  child: ChildProcess;
  outFile: string;
  offset: number;
  summary: Record<string, any> | null;
}

interface SamplerSlice {
  pssMb: number | null;
  rssMb: number | null;
  samples: number;
  errors: number;
}

/** Start the external /proc/<pid>/smaps_rollup sampler for one long-lived arm. */
function startSampler(arm: 'lite' | 'r2', targetPid: number, intervalMs = 30): SamplerHandle {
  const outFile = path.join(outDir, `mem-${arm}.ndjson`);
  fs.writeFileSync(outFile, '');
  const child = spawn(
    process.execPath,
    [SAMPLER_SCRIPT, '--pid', String(targetPid), '--interval-ms', String(intervalMs), '--out', outFile],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const handle: SamplerHandle = { arm, child, outFile, offset: 0, summary: null };
  let stdout = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8');
  });
  child.on('exit', () => {
    const line = stdout.trim().split('\n').filter(Boolean).pop();
    if (line) {
      try {
        handle.summary = JSON.parse(line) as Record<string, any>;
      } catch {
        handle.summary = null;
      }
    }
  });
  return handle;
}

async function stopSampler(handle: SamplerHandle | null): Promise<Record<string, any> | null> {
  if (!handle) return null;
  if (handle.child.exitCode == null) {
    handle.child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (handle.child.exitCode == null) handle.child.kill('SIGKILL');
        resolve();
      }, 5_000);
      handle.child.on('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  return handle.summary;
}

/**
 * Read samples written since the previous call. Missing samples stay `null`:
 * a gap in the external sampler must never be reported as 0 MiB.
 */
function readSamplerSlice(handle: SamplerHandle | null): SamplerSlice {
  if (!handle) return { pssMb: null, rssMb: null, samples: 0, errors: 0 };
  let text = '';
  try {
    const buffer = fs.readFileSync(handle.outFile);
    text = buffer.subarray(handle.offset).toString('utf8');
  } catch {
    return { pssMb: null, rssMb: null, samples: 0, errors: 1 };
  }
  const complete = text.lastIndexOf('\n');
  if (complete < 0) return { pssMb: null, rssMb: null, samples: 0, errors: 0 };
  const chunk = text.slice(0, complete + 1);
  handle.offset += Buffer.byteLength(chunk);
  let pssKb = 0;
  let rssKb = 0;
  let samples = 0;
  let errors = 0;
  for (const line of chunk.split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line) as { pssKb?: number; rssKb?: number; error?: string };
      if (record.error || typeof record.pssKb !== 'number') {
        errors += 1;
        continue;
      }
      samples += 1;
      pssKb = Math.max(pssKb, record.pssKb);
      rssKb = Math.max(rssKb, Number(record.rssKb ?? 0));
    } catch {
      errors += 1;
    }
  }
  return {
    pssMb: samples ? Math.round(pssKb / 1024) : null,
    rssMb: samples ? Math.round(rssKb / 1024) : null,
    samples,
    errors,
  };
}

/** Latest valid external PSS/RSS sample (idle residual), null when none. */
function readLatestSample(handle: SamplerHandle | null): { pssMb: number | null; rssMb: number | null } {
  if (!handle) return { pssMb: null, rssMb: null };
  try {
    const lines = fs.readFileSync(handle.outFile, 'utf8').split('\n').filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const record = JSON.parse(lines[index]!) as { pssKb?: number; rssKb?: number; error?: string };
      if (!record.error && typeof record.pssKb === 'number') {
        return { pssMb: Math.round(record.pssKb / 1024), rssMb: Math.round(Number(record.rssKb ?? 0) / 1024) };
      }
    }
  } catch {
    /* no samples yet */
  }
  return { pssMb: null, rssMb: null };
}

async function startArm(arm: 'lite' | 'r2', args: string[]): Promise<ArmServer> {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', SERVER_SCRIPT, '--arm', arm, '--snapshot', snapshotFile, '--port', '0', ...args],
    { cwd: path.resolve(here, '..'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } },
  );
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  const port = await new Promise<number>((resolve, reject) => {
    let buffered = '';
    const timer = setTimeout(() => reject(new Error(`arm ${arm} did not start: ${stderr.slice(-1500)}`)), 180_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as { event?: string; port?: number };
          if (parsed.event === 'audit-server-ready' && parsed.port) {
            clearTimeout(timer);
            resolve(parsed.port);
          }
        } catch {
          /* banner */
        }
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`arm ${arm} exited (${code}): ${stderr.slice(-1500)}`));
    });
  });
  return { arm, port, child, pid: child.pid ?? 0 };
}

async function stopArm(server: ArmServer | null): Promise<void> {
  if (!server) return;
  server.stopping = true;
  try {
    await get(server.port, '/__audit/quit', 5_000);
  } catch {
    /* gone */
  }
  await sleep(80);
  if (!server.child.killed) server.child.kill('SIGKILL');
}

async function metrics(port: number): Promise<Record<string, any>> {
  const response = await get(port, '/__audit/metrics', 30_000);
  return JSON.parse(response.body) as Record<string, any>;
}

async function reset(port: number): Promise<void> {
  await get(port, '/__audit/reset', 30_000);
}

function pct(sorted: number[], fraction: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))]!;
}
const r2 = (value: number): number => Math.round(value * 100) / 100;

interface WaveResult {
  ok: number;
  failed: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  rps: number;
  server: {
    loopPct: number;
    lagP95: number;
    lagP99: number;
    lagMax: number;
    rssMb: number;
    pssMb: number;
    heapMb: number;
    cpuUserMs: number;
    cpuSysMs: number;
    /** R2 (re)builds during the wave: the Lite fallback count. */
    legacyCalls: number;
    /** Requests answered by Lite during the wave. */
    servedLite: number;
    /** Store disk I/O during the wave (bytes read, document parses, loads). */
    bytesRead: number;
    documentParses: number;
    cityDocumentLoads: number;
    /** Retained source bytes at the end of the wave (city cache + pinned facets). */
    cachedCityBytes: number;
    pinnedFacetBytes: number;
    /** Peak during the wave (50 ms sampler), not just the post-wave value. */
    peakPssMb: number;
    peakRssMb: number;
    peakHeapMb: number;
    peakSamples: number;
    /** External /proc sampler peak for this cell (null when it took no sample). */
    externalPeakPssMb: number | null;
    externalPeakRssMb: number | null;
    externalSamples: number;
    externalErrors: number;
  };
}

async function runWave(
  port: number,
  urls: string[],
  concurrency: number,
  total: number,
  sampler: SamplerHandle | null = null,
): Promise<WaveResult> {
  await reset(port);
  // Drop samples collected before the wave so the external peak belongs to this cell.
  readSamplerSlice(sampler);
  const before = await metrics(port);
  const latencies: number[] = [];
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
          const response = await get(port, urls[index % urls.length]!);
          latencies.push(response.ms);
          if (response.status === 200) ok += 1;
          else failed += 1;
        } catch {
          failed += 1;
        }
      }
    }),
  );
  const wallMs = performance.now() - started;
  const after = await metrics(port);
  const external = readSamplerSlice(sampler);
  latencies.sort((a, b) => a - b);
  const storeBefore = (before.lite?.store ?? {}) as Record<string, number>;
  const storeAfter = (after.lite?.store ?? {}) as Record<string, number>;
  return {
    ok,
    failed,
    p50: r2(pct(latencies, 0.5)),
    p95: r2(pct(latencies, 0.95)),
    p99: r2(pct(latencies, 0.99)),
    max: r2(latencies.at(-1) ?? 0),
    rps: r2(total / (wallMs / 1000)),
    server: {
      loopPct: after.eventLoop.utilizationPct,
      lagP95: after.eventLoop.lag.p95Ms,
      lagP99: after.eventLoop.lag.p99Ms,
      lagMax: after.eventLoop.lag.maxMs,
      rssMb: Math.round(after.memory.rssBytes / 1048576),
      pssMb: Math.round((after.memory.pssBytes ?? 0) / 1048576),
      heapMb: Math.round(after.memory.heapUsedBytes / 1048576),
      cpuUserMs: after.cpu.userMs,
      cpuSysMs: after.cpu.systemMs,
      legacyCalls: Number(after.legacyCalls ?? 0),
      servedLite: Number((after.lite as Record<string, number> | null)?.servedLite ?? 0),
      bytesRead: Number(storeAfter.bytesRead ?? 0) - Number(storeBefore.bytesRead ?? 0),
      documentParses: Number(storeAfter.documentParses ?? 0) - Number(storeBefore.documentParses ?? 0),
      cityDocumentLoads: Number(storeAfter.cityDocumentLoads ?? 0) - Number(storeBefore.cityDocumentLoads ?? 0),
      cachedCityBytes: Number(storeAfter.cachedCityBytes ?? 0),
      pinnedFacetBytes: Number(storeAfter.pinnedFacetBytes ?? 0),
      peakPssMb: Math.round(Number(after.peakMemory?.pssBytes ?? 0) / 1048576),
      peakRssMb: Math.round(Number(after.peakMemory?.rssBytes ?? 0) / 1048576),
      peakHeapMb: Math.round(Number(after.peakMemory?.heapUsedBytes ?? 0) / 1048576),
      peakSamples: Number(after.peakMemory?.samples ?? 0),
      externalPeakPssMb: external.pssMb,
      externalPeakRssMb: external.rssMb,
      externalSamples: external.samples,
      externalErrors: external.errors,
    },
  };
}


interface ArmRun {
  repeat: number;
  arm: 'lite' | 'r2';
  /** First-cycle cold request only: the process is long-lived across cycles. */
  coldMs: number | null;
  warm: WaveResult;
  scenarios: Record<string, Record<string, WaveResult>>;
  health: { probes: number; failed: number; p95: number; max: number };
  switchMs: number | null;
  switchErrors: number;
  residual: Array<{ seconds: number; heapMb: number; rssMb: number | null; pssMb: number | null }>;
  finalMemory: { rssMb: number; pssMb: number; heapMb: number };
}

/** Health probes in parallel with a catalog wave. */
async function healthUnderLoad(
  port: number,
  urls: string[],
  concurrency: number,
  total: number,
  sampler: SamplerHandle | null = null,
): Promise<ArmRun['health']> {
  const latencies: number[] = [];
  let failed = 0;
  let running = true;
  const probe = (async () => {
    while (running) {
      try {
        const response = await get(port, '/healthz', 15_000);
        latencies.push(response.ms);
        if (response.status !== 200) failed += 1;
      } catch {
        failed += 1;
      }
      await sleep(25);
    }
  })();
  await runWave(port, urls, concurrency, total, sampler);
  running = false;
  await probe;
  latencies.sort((a, b) => a - b);
  return { probes: latencies.length, failed, p95: r2(pct(latencies, 0.95)), max: r2(latencies.at(-1) ?? 0) };
}

async function runArm(
  arm: 'lite' | 'r2',
  repeat: number,
  server: ArmServer,
  sampler: SamplerHandle | null,
  options: { measureCold: boolean; measureResidual: boolean; genDir: string },
): Promise<ArmRun> {
  {
    const singleUrl = url({ city: 'moskva', sort: 'time', limit: 24, offset: 0 });
    // QA 2026-12-24: one long-lived process per arm — the cold request is only
    // meaningful on the first cycle, later cycles reuse the same PID and cache.
    let coldMs: number | null = null;
    if (options.measureCold) {
      const coldStarted = performance.now();
      await get(server.port, singleUrl);
      coldMs = r2(performance.now() - coldStarted);
    }
    const warm = await runWave(server.port, [singleUrl], 1, requestsPerWave, sampler);

    const scenarios: Record<string, Record<string, WaveResult>> = {};
    for (const [name, queries] of Object.entries(SCENARIOS)) {
      const urls = queries.map(url);
      scenarios[name] = {};
      // Warm every city/document of this scenario before measuring it: the first
      // request of a city pays the document read in both arms.
      for (const warmUrl of urls) await get(server.port, warmUrl);
      for (const concurrency of concurrencies) {
        scenarios[name]![String(concurrency)] = await runWave(
          server.port,
          urls,
          concurrency,
          requestsPerWave,
          sampler,
        );
        await sleep(50);
      }
    }

    const health = await healthUnderLoad(
      server.port,
      SCENARIOS['multi-city']!.map(url),
      8,
      requestsPerWave,
      sampler,
    );

    // Generation switch under load (Lite). R2 has no generation: same load only.
    let switchMs: number | null = null;
    let switchErrors = 0;
    const switchUrls = SCENARIOS['multi-city']!.map(url);
    const normalize = (raw: string) => {
      const body = JSON.parse(raw);
      delete body.generatedAt;
      return { digest: createHash('sha256').update(JSON.stringify(body)).digest('hex'), total: body.total };
    };
    const witness = async (target = singleUrl) => {
      const response = await get(server.port, target);
      if (response.status !== 200) throw new Error(`witness HTTP ${response.status}`);
      return normalize(response.body);
    };
    const fullWitness = arm === 'lite' ? await witness() : null;
    const fullByUrl = new Map<string, string>();
    const observedByUrl = new Map<string, Map<string, number>>();
    if (arm === 'lite') for (const target of switchUrls) fullByUrl.set(target, (await witness(target)).digest);
    const beforeSwitch = arm === 'lite' ? await metrics(server.port) : null;
    await reset(server.port);
    let switching = true;
    let cursor = 0;
    const switchLoad = (async () => {
      while (switching) {
        const index = cursor;
        cursor += 1;
        try {
          const target = switchUrls[index % switchUrls.length]!;
          const response = await get(server.port, target);
          if (response.status !== 200) switchErrors += 1;
          else if (arm === 'lite') {
            const digest = normalize(response.body).digest;
            const seen = observedByUrl.get(target) ?? new Map<string, number>();
            seen.set(digest, (seen.get(digest) ?? 0) + 1);
            observedByUrl.set(target, seen);
          }
        } catch {
          switchErrors += 1;
        }
      }
    })();
    await sleep(120);
    if (arm === 'lite') {
      // The publisher runs in its own process (as in production): the driver keeps
      // serving requests while the generation is built, published and swapped.
      const started = performance.now();
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            '--import', 'tsx', path.join(here, 'lite-events-bench-switch.ts'),
            '--snapshot', snapshotFile,
            '--dir', options.genDir,
            '--sequence', String(repeat + 1),
            '--lease', String(leaseMs),
          ],
          { cwd: path.resolve(here, '..'), stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let stderr = '';
        child.stderr?.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        child.on('exit', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`switch publisher exited ${code}: ${stderr.slice(-800)}`));
        });
      });
      switchMs = r2(performance.now() - started);
    }
    switching = false;
    await switchLoad;
    let final = await metrics(server.port);
    if (arm === 'lite') {
      const switched = readLiteEventsPointer(options.genDir);
      if (switched?.current?.sequence !== repeat + 1 || switched.watermark !== repeat + 1 || switched.previous?.sequence !== 1) throw new Error('monotonic publication pointer check failed');
      const subsetWitness = await witness();
      let observedResponses = 0;
      let unexpectedResponses = 0;
      for (const target of switchUrls) {
        const subset = await witness(target);
        for (const [digest, count] of observedByUrl.get(target) ?? []) {
          observedResponses += count;
          if (digest !== fullByUrl.get(target) && digest !== subset.digest) unexpectedResponses += count;
        }
      }
      if (!observedResponses || unexpectedResponses) throw new Error(`switch payload mismatch: observed=${observedResponses} unexpected=${unexpectedResponses}`);
      const afterSwitch = await metrics(server.port);
      if (subsetWitness.digest === fullWitness?.digest || afterSwitch.legacyCalls !== 0 || afterSwitch.lite.store.generationSwitches <= beforeSwitch!.lite.store.generationSwitches || afterSwitch.lite.servedLite <= beforeSwitch!.lite.servedLite) throw new Error('subset adoption witness failed');
      const rolled = rollbackLiteEventsGeneration(options.genDir);
      const restored = readLiteEventsPointer(options.genDir);
      const afterRollbackWitness = await witness();
      for (const target of switchUrls) if ((await witness(target)).digest !== fullByUrl.get(target)) throw new Error('full rollback payload mismatch');
      const afterRollback = await metrics(server.port);
      if (restored?.current?.sequence !== 1 || restored.watermark !== repeat + 1 || afterRollbackWitness.digest !== fullWitness?.digest || afterRollback.legacyCalls !== 0 || afterRollback.lite.store.generationSwitches <= afterSwitch.lite.store.generationSwitches || afterRollback.lite.servedLite <= afterSwitch.lite.servedLite) throw new Error('rollback adoption witness failed');
      console.log(JSON.stringify({ phase: 'generation-transition', repeat, pid: server.pid, published: switched.current.sequence, previous: switched.previous?.sequence, watermark: switched.watermark, rollback: restored.current.sequence, rollbackWatermark: restored.watermark, fullWitness, subsetWitness, afterRollbackWitness, previousSwitches: beforeSwitch!.lite.store.generationSwitches, switchedCount: afterSwitch.lite.store.generationSwitches, rollbackCount: afterRollback.lite.store.generationSwitches, servedLite: afterRollback.lite.servedLite, legacyCalls: afterRollback.legacyCalls, observedResponses, unexpectedResponses, switchErrors, rollbackResult: rolled }));
      final = afterRollback;
    }
    // Idle residual: the same long-lived process stays alive with the generation
    // loaded and nothing in flight. Heap comes from the process; PSS/RSS come from
    // the external /proc sampler and stay `null` when it took no sample.
    const residual: Array<{ seconds: number; heapMb: number; rssMb: number | null; pssMb: number | null }> = [];
    if (options.measureResidual && residualSeconds.length) {
      let elapsed = 0;
      for (const seconds of residualSeconds) {
        await sleep(Math.max(0, (seconds - elapsed) * 1000));
        elapsed = seconds;
        const idle = await metrics(server.port);
        const external = readLatestSample(sampler);
        residual.push({
          seconds,
          heapMb: Math.round(idle.memory.heapUsedBytes / 1048576),
          rssMb: external.rssMb,
          pssMb: external.pssMb,
        });
      }
    }
    return {
      repeat,
      arm,
      coldMs,
      warm,
      scenarios,
      health,
      switchMs,
      switchErrors,
      residual,
      finalMemory: {
        rssMb: readLatestSample(sampler).rssMb ?? Math.round(final.memory.rssBytes / 1048576),
        pssMb: readLatestSample(sampler).pssMb ?? Math.round((final.memory.pssBytes ?? 0) / 1048576),
        heapMb: Math.round(final.memory.heapUsedBytes / 1048576),
      },
    };
  }
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** Median that reports «no data» as null instead of a fake zero. */
function medianOrNull(values: number[]): number | null {
  if (!values.length) return null;
  return median(values);
}

interface Aggregate {
  p50: number;
  p95: number;
  p99: number;
  rps: number;
  failed: number;
  loopPct: number;
  lagP95: number;
  lagP99: number;
  lagMax: number;
  pssMb: number;
  rssMb: number;
  heapMb: number;
  cpuUserMs: number;
  legacyCalls: number;
  servedLite: number;
  bytesRead: number;
  documentParses: number;
  cityDocumentLoads: number;
  cachedCityBytes: number;
  pinnedFacetBytes: number;
  peakPssMb: number;
  peakRssMb: number;
  peakHeapMb: number;
}

function aggregate(waves: WaveResult[]): Aggregate {
  return {
    p50: median(waves.map((wave) => wave.p50)),
    p95: median(waves.map((wave) => wave.p95)),
    p99: median(waves.map((wave) => wave.p99)),
    rps: median(waves.map((wave) => wave.rps)),
    failed: waves.reduce((sum, wave) => sum + wave.failed, 0),
    loopPct: median(waves.map((wave) => wave.server.loopPct)),
    lagP95: median(waves.map((wave) => wave.server.lagP95)),
    lagP99: median(waves.map((wave) => wave.server.lagP99)),
    lagMax: Math.max(...waves.map((wave) => wave.server.lagMax)),
    pssMb: median(waves.map((wave) => wave.server.pssMb)),
    rssMb: median(waves.map((wave) => wave.server.rssMb)),
    heapMb: median(waves.map((wave) => wave.server.heapMb)),
    cpuUserMs: median(waves.map((wave) => wave.server.cpuUserMs)),
    legacyCalls: median(waves.map((wave) => wave.server.legacyCalls)),
    servedLite: median(waves.map((wave) => wave.server.servedLite)),
    bytesRead: median(waves.map((wave) => wave.server.bytesRead)),
    documentParses: median(waves.map((wave) => wave.server.documentParses)),
    cityDocumentLoads: median(waves.map((wave) => wave.server.cityDocumentLoads)),
    cachedCityBytes: median(waves.map((wave) => wave.server.cachedCityBytes)),
    pinnedFacetBytes: median(waves.map((wave) => wave.server.pinnedFacetBytes)),
    peakPssMb: median(waves.map((wave) => wave.server.peakPssMb)),
    peakRssMb: median(waves.map((wave) => wave.server.peakRssMb)),
    peakHeapMb: median(waves.map((wave) => wave.server.peakHeapMb)),
  };
}



async function main(): Promise<void> {
  const snapshot = readAuditSnapshot(snapshotFile);
  const genDir = path.join(workDir, 'lite-events');
  fs.rmSync(genDir, { recursive: true, force: true });
  const buildStarted = performance.now();
  const projection = buildLiteEventsProjection({
    sessions: snapshot.sessions,
    filterSessions: snapshot.sessions,
    sourceBuiltAt: Date.now(),
    sequence: 1,
    builtAt: Date.now(),
  });
  const buildMs = performance.now() - buildStarted;
  let bytes = 0;
  for (const body of projection.files.values()) bytes += Buffer.byteLength(body);
  const publishStarted = performance.now();
  publishLiteEventsGeneration(genDir, { manifest: projection.manifest, files: projection.files, leaseMs, now: Date.now() });
  const publishMs = performance.now() - publishStarted;
  let diskBytes = 0;
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else diskBytes += fs.statSync(full).size;
    }
  };
  walk(genDir);
  const generation = {
    events: projection.manifest.facets.events,
    cityKeys: Object.keys(projection.manifest.cities).length,
    files: projection.files.size,
    bytes,
    diskBytes,
    buildMs: r2(buildMs),
    publishMs: r2(publishMs),
    snapshotSessions: snapshot.sessions.length,
  };
  console.log(JSON.stringify({ phase: 'generation', ...generation }));

  const runs: ArmRun[] = [];
  // QA 2026-12-24: one long-lived process per arm + one external /proc sampler
  // per arm for the whole matrix (6-10 cycles on the same PIDs, including
  // repeated generation switches and idle), instead of a fresh process per repeat.
  const arms: Record<'lite' | 'r2', ArmServer> = {
    lite: await startArm('lite', ['--dir', genDir]),
    r2: await startArm('r2', []),
  };
  const samplers: Record<'lite' | 'r2', SamplerHandle> = {
    lite: startSampler('lite', arms.lite.pid),
    r2: startSampler('r2', arms.r2.pid),
  };
  console.log(JSON.stringify({
    phase: 'arms',
    pids: { lite: arms.lite.pid, r2: arms.r2.pid },
    samplerPids: { lite: samplers.lite.child.pid, r2: samplers.r2.child.pid },
    repeats,
  }));
  const armPids = { lite: arms.lite.pid, r2: arms.r2.pid };
  let samplerSummaries: Record<string, any> | null = null;
  try {
    for (let repeat = 1; repeat <= repeats; repeat += 1) {
      const order: Array<'lite' | 'r2'> = repeat % 2 === 1 ? ['lite', 'r2'] : ['r2', 'lite'];
      for (const arm of order) {
        const run = await runArm(arm, repeat, arms[arm], samplers[arm], {
          measureCold: repeat === 1,
          measureResidual: repeat === repeats,
          genDir,
        });
        runs.push(run);
        console.log(JSON.stringify({
          phase: 'run',
          repeat,
          arm,
          pid: arms[arm].pid,
          coldMs: run.coldMs,
          warmP50: run.warm.p50,
          warmP95: run.warm.p95,
          externalPeakPssMb: run.warm.server.externalPeakPssMb,
          externalSamples: run.warm.server.externalSamples,
          externalErrors: run.warm.server.externalErrors,
          health: run.health,
          switchMs: run.switchMs,
          switchErrors: run.switchErrors,
          residual: run.residual,
        }));
        // runArm already verified rollback to previous full generation on the same PID; watermark is retained.
      }
    }
  } finally {
    const summaries = {
      lite: await stopSampler(samplers.lite),
      r2: await stopSampler(samplers.r2),
    };
    samplerSummaries = summaries;
    await stopArm(arms.lite);
    await stopArm(arms.r2);
    console.log(JSON.stringify({
      phase: 'arms-stopped',
      samplerSummaries: summaries,
    }));
  }


  const summary: Record<string, any> = { phase: 'summary', repeats, requestsPerWave, concurrencies, generation, scenarios: {} };
  const armRuns = (arm: 'lite' | 'r2'): ArmRun[] => runs.filter((run) => run.arm === arm);
  for (const scenario of Object.keys(SCENARIOS)) {
    summary.scenarios[scenario] = {};
    for (const concurrency of concurrencies) {
      const cell: Record<string, Aggregate> = {};
      for (const arm of ['lite', 'r2'] as const) {
        const waves = armRuns(arm)
          .map((run) => run.scenarios[scenario]![String(concurrency)]!)
          .filter(Boolean);
        cell[arm] = aggregate(waves);
      }
      summary.scenarios[scenario][String(concurrency)] = cell;
    }
  }
  summary.cold = {
    lite: medianOrNull(armRuns('lite').map((run) => run.coldMs).filter((value): value is number => value != null)),
    r2: medianOrNull(armRuns('r2').map((run) => run.coldMs).filter((value): value is number => value != null)),
  };
  // External /proc sampler evidence: one PID per arm, sample counts, intervals,
  // read errors and the absolute measured peak — never a zero-filled gap.
  summary.memory = {};
  for (const arm of ['lite', 'r2'] as const) {
    const perCell: Record<string, Record<string, number | null>> = {};
    for (const scenario of Object.keys(SCENARIOS)) {
      perCell[scenario] = {};
      for (const concurrency of concurrencies) {
        const peaks = armRuns(arm)
          .map((run) => run.scenarios[scenario]?.[String(concurrency)]?.server.externalPeakPssMb)
          .filter((value): value is number => typeof value === 'number');
        perCell[scenario]![String(concurrency)] = peaks.length ? Math.max(...peaks) : null;
      }
    }
    summary.memory[arm] = {
      pid: armPids[arm],
      sampler: samplerSummaries?.[arm] ?? null,
      perCellPeakPssMb: perCell,
    };
  }
  summary.warm = {
    lite: aggregate(armRuns('lite').map((run) => run.warm)),
    r2: aggregate(armRuns('r2').map((run) => run.warm)),
  };
  for (const arm of ['lite', 'r2'] as const) {
    const healthRuns = armRuns(arm).map((run) => run.health);
    summary[`health_${arm}`] = {
      probes: median(healthRuns.map((entry) => entry.probes)),
      failed: healthRuns.reduce((sum, entry) => sum + entry.failed, 0),
      p95: median(healthRuns.map((entry) => entry.p95)),
      max: Math.max(...healthRuns.map((entry) => entry.max)),
    };
  }
  summary.switch = {
    litePublishMs: median(armRuns('lite').map((run) => run.switchMs ?? 0)),
    liteErrors: armRuns('lite').reduce((sum, run) => sum + run.switchErrors, 0),
    r2SameLoadErrors: armRuns('r2').reduce((sum, run) => sum + run.switchErrors, 0),
  };
  summary.finalPssMb = {
    lite: median(armRuns('lite').map((run) => run.finalMemory.pssMb)),
    r2: median(armRuns('r2').map((run) => run.finalMemory.pssMb)),
  };
  // Peak PSS per repeat from the EXTERNAL sampler: the same PID carries all
  // repeats, so equal peaks across cycles are the no-accumulation evidence.
  for (const arm of ['lite', 'r2'] as const) {
    summary[`externalPeakPssMbByRepeat_${arm}`] = armRuns(arm).map((run) => {
      const waves = [...Object.values(run.scenarios).flatMap((byConc) => Object.values(byConc)), run.warm];
      const peaks = waves
        .map((wave) => wave?.server.externalPeakPssMb)
        .filter((value): value is number => typeof value === 'number');
      return peaks.length ? Math.max(...peaks) : null;
    });
  }
  summary.residual = {};
  for (const arm of ['lite', 'r2'] as const) {
    const samples = armRuns(arm).flatMap((run) => run.residual);
    const numeric = (values: Array<number | null>): number[] =>
      values.filter((value): value is number => typeof value === 'number');
    summary.residual[arm] = residualSeconds.map((seconds) => {
      const at = samples.filter((sample) => sample.seconds === seconds);
      return {
        seconds,
        heapMb: at.length ? median(at.map((sample) => sample.heapMb)) : null,
        rssMb: medianOrNull(numeric(at.map((sample) => sample.rssMb))),
        pssMb: medianOrNull(numeric(at.map((sample) => sample.pssMb))),
      };
    });
  }
  fs.writeFileSync(path.join(outDir, 'lite-events-bench-http.json'), JSON.stringify({ ...summary, runs }, null, 1));
  console.log(JSON.stringify(summary));
}

await main();
