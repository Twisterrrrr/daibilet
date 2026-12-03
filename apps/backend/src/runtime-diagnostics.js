import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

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
    const routeGroup = pathname === '/api/health'
      ? 'api_health'
      : pathname.startsWith('/api/admin')
        ? 'api_admin'
        : pathname.startsWith('/api/v1/tc')
          ? 'api_ticketscloud'
          : pathname.startsWith('/api/v1/tep')
            ? 'api_teplohod'
            : pathname.startsWith('/api/db/')
              ? 'api_database'
              : pathname.startsWith('/api/auth/') || pathname.startsWith('/api/account/') || pathname.startsWith('/api/user/auth/')
                ? 'api_auth_account'
                : pathname.startsWith('/api/')
                  ? 'api_other'
                  : 'non_api';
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
