import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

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
export function startRuntimeDiagnostics({ server, getCacheSizes, intervalMs = 60_000, log = console.info }) {
  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  let activeRequests = 0;
  let routeGroupCounts = Object.create(null);
  let previousElu = performance.eventLoopUtilization();
  let previousCpu = process.cpuUsage();

  server.on('request', (request, response) => {
    activeRequests += 1;
    const pathname = String(request.url || '/').split('?', 1)[0];
    const routeGroup = classifyRouteGroup(pathname);
    routeGroupCounts[routeGroup] = (routeGroupCounts[routeGroup] || 0) + 1;
    response.once('close', () => { activeRequests = Math.max(0, activeRequests - 1); });
  });

  const timer = setInterval(() => {
    try {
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
      };
      log(`[api-runtime-diagnostics] ${JSON.stringify({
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
        routeGroups: routeGroupCounts,
        cacheSizes,
      })}`);
      routeGroupCounts = Object.create(null);
      histogram.reset();
    } catch (error) {
      log(`[api-runtime-diagnostics] collection_failed=${error instanceof Error ? error.name : 'unknown'}`);
    }
  }, intervalMs);
  timer.unref();

  const stop = () => {
    clearInterval(timer);
    histogram.disable();
  };
  server.once('close', stop);
  return stop;
}
