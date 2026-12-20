import { constants, monitorEventLoopDelay, performance, PerformanceObserver } from 'node:perf_hooks';

let diagnosticServers = 0;
export const isApiProcessDiagnosticsActive = () => diagnosticServers > 0;

const DISABLED_VALUES = new Set(['0', 'false', 'no', 'off']);

export function isRuntimeDiagnosticsEnabled(value = process.env.DAIBILET_API_DIAGNOSTICS) {
  return !DISABLED_VALUES.has(String(value ?? '').trim().toLowerCase());
}

export function classifyRouteGroup(pathname) {
  if (pathname === '/api/health') return 'api_health';
  if (/^\/api\/public\/events\/[^/]+$/.test(pathname) && pathname !== '/api/public/events/freshness') return 'api_event_pdp';
  if (pathname === '/api/public/events' || pathname === '/api/public/home' || pathname === '/api/public/landings-catalog') return 'api_catalog';
  if (pathname === '/api/public/destinations' || /^\/api\/public\/cities\/[^/]+$/.test(pathname)) return 'api_cities';
  if (pathname === '/api/public/venues' || pathname.startsWith('/api/public/venues/')) return 'api_venues';
  if (pathname === '/api/public/search' || pathname.startsWith('/api/public/search/')) return 'api_search';
  if (pathname.startsWith('/api/admin')) return 'api_admin';
  if (pathname.startsWith('/api/v1/tc')) return 'api_ticketscloud';
  if (pathname.startsWith('/api/v1/tep')) return 'api_teplohod';
  if (pathname.startsWith('/api/db/')) return 'api_database';
  if (pathname.startsWith('/api/auth/') || pathname.startsWith('/api/account/') || pathname.startsWith('/api/user/auth/')) return 'api_auth_account';
  if (pathname.startsWith('/api/')) return 'api_other';
  return 'non_api';
}

/**
 * Start bounded, content-free API process diagnostics. The returned function
 * stops the timer and event-loop histogram for tests and graceful shutdown.
 */
export function startRuntimeDiagnostics({ server, getCacheSizes, getPoolMetrics = () => ({}), intervalMs = 60_000, log = console.info }) {
  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  diagnosticServers += 1;
  let activeRequests = 0;
  let routeGroupCounts = Object.create(null);
  const activeRouteGroups = Object.create(null);
  let previousElu = performance.eventLoopUtilization();
  let previousCpu = process.cpuUsage();

  let requests = Object.create(null);
  let peakActiveRequests = 0;
  let lastSample = performance.now();
  let slowLogs = 0;
  let pools = {};
  let peakWaiting = Object.create(null);
  const freshGc = () => ({ count: 0, totalMs: 0, maxMs: 0, majorCount: 0 });
  let gc = freshGc();
  const addGc = (entries) => {
    for (const entry of entries) {
      gc.count += 1;
      gc.totalMs += entry.duration;
      gc.maxMs = Math.max(gc.maxMs, entry.duration);
      if (entry.detail?.kind === constants.NODE_PERFORMANCE_GC_MAJOR) gc.majorCount += 1;
    }
  };
  const observer = new PerformanceObserver((list) => addGc(list.getEntries()));
  observer.observe({ entryTypes: ['gc'] });

  const samplePools = () => {
    try {
      const next = getPoolMetrics();
      pools = {};
      for (const key of ['legacy', 'prisma']) {
        const pool = next[key];
        if (!pool) continue;
        pools[key] = { total: pool.total, idle: pool.idle, waiting: pool.waiting };
        peakWaiting[key] = Math.max(peakWaiting[key] || 0, pool.waiting);
      }
    } catch {
      pools = {};
    }
  };
  const poolTimer = setInterval(samplePools, 1000);
  poolTimer.unref();

  const onRequest = (request, response) => {
    activeRequests += 1;
    peakActiveRequests = Math.max(peakActiveRequests, activeRequests);
    const started = performance.now();
    const pathname = String(request.url || '/').split('?', 1)[0];
    const routeGroup = classifyRouteGroup(pathname);
    activeRouteGroups[routeGroup] = (activeRouteGroups[routeGroup] || 0) + 1;
    routeGroupCounts[routeGroup] = (routeGroupCounts[routeGroup] || 0) + 1;
    const done = (aborted) => {
      response.removeListener('finish', finish);
      response.removeListener('close', close);
      activeRequests = Math.max(0, activeRequests - 1);
      if (--activeRouteGroups[routeGroup] === 0) delete activeRouteGroups[routeGroup];
      const durationMs = Math.round(performance.now() - started);
      const row = requests[routeGroup] ??= { completed: 0, aborted: 0, totalMs: 0, maxMs: 0 };
      row[aborted ? 'aborted' : 'completed'] += 1;
      row.totalMs += durationMs;
      row.maxMs = Math.max(row.maxMs, durationMs);
      if (durationMs >= 1000 && slowLogs < 4) {
        slowLogs += 1;
        log('[api-runtime-slow] ' + JSON.stringify({
          routeGroup, durationMs, status: aborted ? null : response.statusCode, aborted,
        }));
      }
    };
    const finish = () => done(false);
    const close = () => done(true);
    response.once('finish', finish);
    response.once('close', close);
  };
  // Run before the actual handler so sync work before its first await is timed.
  server.prependListener('request', onRequest);

  const timer = setInterval(() => {
    try {
      const now = performance.now();
      const intervalActualMs = Math.round(now - lastSample);
      lastSample = now;
      samplePools();
      addGc(observer.takeRecords());
      const memory = process.memoryUsage();
      const elu = performance.eventLoopUtilization(previousElu);
      previousElu = performance.eventLoopUtilization();
      const cpu = process.cpuUsage(previousCpu);
      previousCpu = process.cpuUsage();
      const cacheSizes = getCacheSizes();
      const delay = {
        p50_ms: Number((histogram.percentile(50) / 1e6).toFixed(1)),
        p95_ms: Number((histogram.percentile(95) / 1e6).toFixed(1)),
        p99_ms: Number((histogram.percentile(99) / 1e6).toFixed(1)),
        max_ms: Number((histogram.max / 1e6).toFixed(1)),
      };
      log(`[api-runtime-diagnostics] ${JSON.stringify({
        atUtc: new Date().toISOString(),
        pid: process.pid,
        rss: memory.rss,
        heapUsed: memory.heapUsed,
        heapTotal: memory.heapTotal,
        external: memory.external,
        arrayBuffers: memory.arrayBuffers,
        eventLoopDelay: delay,
        eventLoopUtilization: Number(elu.utilization.toFixed(4)),
        cpuUserMicros: cpu.user,
        cpuSystemMicros: cpu.system,
        activeRequests,
        activeRouteGroups,
        peakActiveRequests,
        intervalActualMs,
        gc: { ...gc, totalMs: Math.round(gc.totalMs), maxMs: Math.round(gc.maxMs) },
        requestDurations: requests,
        pools,
        poolPeakWaiting: peakWaiting,
        routeGroups: routeGroupCounts,
        cacheSizes,
      })}`);
      routeGroupCounts = Object.create(null);
      requests = Object.create(null);
      peakActiveRequests = activeRequests;
      peakWaiting = Object.create(null);
      slowLogs = 0;
      gc = freshGc();
      histogram.reset();
    } catch (error) {
      log(`[api-runtime-diagnostics] collection_failed=${error instanceof Error ? error.name : 'unknown'}`);
    }
  }, intervalMs);
  timer.unref();

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    diagnosticServers -= 1;
    clearInterval(timer);
    clearInterval(poolTimer);
    observer.disconnect();
    server.removeListener('request', onRequest);
    server.removeListener('close', stop);
    histogram.disable();
  };
  server.once('close', stop);
  return stop;
}
