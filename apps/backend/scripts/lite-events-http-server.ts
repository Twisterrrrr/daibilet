/**
 * DAIBILET Lite (Events read path): HTTP audit server.
 *
 * Audit harness only: never imported by `server-entry.ts`, never enabled in
 * production. It mounts the **production** catalog route handler
 * (`createPublicCatalogRouteHandler`) on a real HTTP server and answers
 * `GET /api/public/events` from one arm:
 *
 *   --arm lite  Lite catalog service over a published generation directory
 *   --arm r2    R2 control: `buildPublicCatalogDtoFromSessions` over the same
 *               snapshot (same selection + compose pipeline as `buildPublicCatalogDto`,
 *               minus the shared cache/rebuild and the Prisma slot hydration)
 *
 * `--emulate-hydration` swaps the Prisma slot hydration for a deterministic
 * test double so the R2 control keeps the production order of operations
 * (filter on the snapshot -> hydrate the filtered rows -> rank). Without it the
 * R2 arm behaves like `hydrateSlotsFromDb: false` (frozen slots).
 *
 * Usage:
 *   tsx scripts/lite-events-http-server.ts --arm lite|r2 --snapshot <file>
 *     [--dir <generations dir>] [--port 0] [--emulate-hydration] [--fail-legacy]
 */
import fs from 'node:fs';
import http from 'node:http';
import { parseArgs } from 'node:util';
import { buildPublicCatalogDtoFromSessions } from '../src/public-catalog.dto.js';
import { createPublicCatalogRouteHandler } from '../src/public-catalog-handler.js';
import { createRouteContext } from '../src/routing.js';
import { createLiteEventsCatalogService } from '../src/lite-events-service.js';
import {
  emulateCatalogSlotHydration,
  loadAuditSnapshot,
} from '../src/lite-events-audit-support.js';
import type { PublicCatalogDto, PublicSessionDto } from '../src/types/public.js';
import type { PublicCatalogQuery } from '../src/types/schemas.js';

const { values } = parseArgs({
  options: {
    arm: { type: 'string' },
    snapshot: { type: 'string' },
    dir: { type: 'string' },
    port: { type: 'string', default: '0' },
    'emulate-hydration': { type: 'boolean', default: false },
    'fail-legacy': { type: 'boolean', default: false },
  },
});

const arm = values.arm === 'r2' ? 'r2' : 'lite';
const emulateHydration = values['emulate-hydration'] === true;
const failLegacy = values['fail-legacy'] === true;
// The R2 arm reads the snapshot on every request; the Lite arm reads the generation
// documents. Loading the snapshot eagerly for the Lite arm would inflate its
// resident memory with data the request path never touches, so it is loaded lazily
// (only when a request falls back to R2).
let snapshotSessions: PublicSessionDto[] | null = arm === 'r2' && values.snapshot ? loadAuditSnapshot(values.snapshot) : null;
function sessions(): PublicSessionDto[] {
  if (snapshotSessions === null) {
    snapshotSessions = values.snapshot ? loadAuditSnapshot(values.snapshot) : [];
  }
  return snapshotSessions;
}

let legacyCalls = 0;
let servedRequests = 0;
let failedRequests = 0;
let lastError: string | null = null;

const hydrate = emulateHydration
  ? async (rows: PublicSessionDto[]) => emulateCatalogSlotHydration(rows)
  : undefined;

const r2Build = async (query: PublicCatalogQuery): Promise<PublicCatalogDto> => {
  legacyCalls += 1;
  if (failLegacy) throw new Error('audit: R2 data source unavailable');
  return buildPublicCatalogDtoFromSessions(sessions(), query, {
    hydrateSlotsFromDb: false,
    ...(hydrate ? { hydrateSlots: hydrate } : {}),
  });
};

const liteService = arm === 'lite'
  ? createLiteEventsCatalogService({
      enabled: () => true,
      dir: values.dir ?? '',
      legacy: r2Build,
      warn: () => undefined,
    })
  : null;

const handler = createPublicCatalogRouteHandler({
  buildPublicCatalog: liteService ? liteService.buildCatalog : r2Build,
  invalidatePublicCatalog: () => undefined,
  buildPublicCatalogCount: async () => {
    throw new Error('audit harness: sitemap-count route is not covered');
  },
});


const metricsState = {
  startedAt: performance.now(),
  eventLoopBaseline: performance.eventLoopUtilization(),
  cpuBaseline: process.cpuUsage(),
};

function readPss(): { pssBytes: number | null; anonymousBytes: number | null } {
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

/** Event-loop lag sampler: how late a 20 ms timer actually fires. */
const lagState = { expected: performance.now() + 20, samples: [] as number[], maxLagMs: 0 };
const lagTimer = setInterval(() => {
  const now = performance.now();
  const lagMs = Math.max(0, now - lagState.expected);
  lagState.expected = now + 20;
  lagState.maxLagMs = Math.max(lagState.maxLagMs, lagMs);
  lagState.samples.push(lagMs);
  if (lagState.samples.length > 4000) lagState.samples = lagState.samples.slice(-2000);
}, 20);
lagTimer.unref();

/**
 * Peak memory sampler. The metrics read after a wave only show what is left
 * once the wave drained; a transient peak inside the wave is what matters for
 * the memory budget, so PSS/RSS/heap are sampled every 50 ms and the maximum
 * since the last reset is reported. `/proc/self/smaps_rollup` is one small file
 * read, so 20 samples per second barely touch the measured process.
 */
const memoryPeak = {
  pssBytes: 0,
  rssBytes: 0,
  heapUsedBytes: 0,
  heapTotalBytes: 0,
  externalBytes: 0,
  samples: 0,
};
function sampleMemoryPeak(): void {
  const usage = process.memoryUsage();
  memoryPeak.rssBytes = Math.max(memoryPeak.rssBytes, usage.rss);
  memoryPeak.heapUsedBytes = Math.max(memoryPeak.heapUsedBytes, usage.heapUsed);
  memoryPeak.heapTotalBytes = Math.max(memoryPeak.heapTotalBytes, usage.heapTotal);
  memoryPeak.externalBytes = Math.max(memoryPeak.externalBytes, usage.external);
  const smaps = readPss();
  if (smaps.pssBytes !== null) memoryPeak.pssBytes = Math.max(memoryPeak.pssBytes, smaps.pssBytes);
  memoryPeak.samples += 1;
}
const memoryPeakTimer = setInterval(sampleMemoryPeak, 50);
memoryPeakTimer.unref();
sampleMemoryPeak();

function lagSnapshot(): { maxMs: number; p95Ms: number; p99Ms: number; samples: number } {
  const sorted = [...lagState.samples].sort((left, right) => left - right);
  const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)]! : 0;
  const p99 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(0.99 * sorted.length) - 1)]! : 0;
  return {
    maxMs: Math.round(lagState.maxLagMs * 100) / 100,
    p95Ms: Math.round(p95 * 100) / 100,
    p99Ms: Math.round(p99 * 100) / 100,
    samples: lagState.samples.length,
  };
}

function metrics(): Record<string, unknown> {
  const usage = process.memoryUsage();
  const smaps = readPss();
  const loop = performance.eventLoopUtilization(metricsState.eventLoopBaseline);
  const cpu = process.cpuUsage(metricsState.cpuBaseline);
  return {
    arm,
    pid: process.pid,
    requests: servedRequests,
    failedRequests,
    lastError,
    legacyCalls,
    uptimeMs: Math.round(performance.now() - metricsState.startedAt),
    memory: {
      rssBytes: usage.rss,
      heapUsedBytes: usage.heapUsed,
      heapTotalBytes: usage.heapTotal,
      externalBytes: usage.external,
      pssBytes: smaps.pssBytes,
      anonymousBytes: smaps.anonymousBytes,
    },
    peakMemory: {
      pssBytes: memoryPeak.pssBytes || null,
      rssBytes: memoryPeak.rssBytes,
      heapUsedBytes: memoryPeak.heapUsedBytes,
      heapTotalBytes: memoryPeak.heapTotalBytes,
      externalBytes: memoryPeak.externalBytes,
      samples: memoryPeak.samples,
    },
    eventLoop: {
      utilizationPct: Math.round(loop.utilization * 1000) / 10,
      activeMs: Math.round(loop.active),
      idleMs: Math.round(loop.idle),
      lag: lagSnapshot(),
    },
    cpu: {
      userMs: Math.round(cpu.user / 1000),
      systemMs: Math.round(cpu.system / 1000),
    },
    lite: liteService ? liteService.getMetrics() : null,
  };
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/healthz') {
    // Harness liveness probe used by the P01 benchmark (parallel healthcheck).
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
    return;
  }
  if (url.pathname.startsWith('/__audit/')) {
    const json = (payload: unknown): void => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(payload));
    };
    if (url.pathname === '/__audit/metrics') return json(metrics());
    if (url.pathname === '/__audit/reset') {
      servedRequests = 0;
      failedRequests = 0;
      lastError = null;
      legacyCalls = 0;
      lagState.samples = [];
      lagState.maxLagMs = 0;
      lagState.expected = performance.now() + 20;
      metricsState.eventLoopBaseline = performance.eventLoopUtilization();
      metricsState.cpuBaseline = process.cpuUsage();
      // Peaks are per-wave: seed the baseline, then let the sampler catch the rest.
      memoryPeak.pssBytes = 0;
      memoryPeak.rssBytes = 0;
      memoryPeak.heapUsedBytes = 0;
      memoryPeak.heapTotalBytes = 0;
      memoryPeak.externalBytes = 0;
      memoryPeak.samples = 0;
      sampleMemoryPeak();
      return json({ ok: true });
    }
    if (url.pathname === '/__audit/quit') {
      json({ ok: true });
      setImmediate(() => process.exit(0));
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end('{"error":"unknown audit endpoint"}');
    return;
  }
  const context = createRouteContext(request, response);
  servedRequests += 1;
  Promise.resolve(handler(context))
    .then((handled) => {
      if (!handled) {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end('{"error":"not_found"}');
      }
    })
    .catch((error: unknown) => {
      failedRequests += 1;
      lastError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      if (!response.headersSent) {
        response.writeHead(500, { 'content-type': 'application/json' });
      }
      response.end(JSON.stringify({ error: 'audit_route_failed' }));
    });
});

server.listen(Number(values.port ?? 0), '127.0.0.1', () => {
  const address = server.address();
  const actual = typeof address === 'object' && address ? address.port : Number(values.port ?? 0);
  process.stdout.write(`${JSON.stringify({ event: 'audit-server-ready', arm, port: actual, pid: process.pid })}\n`);
});
