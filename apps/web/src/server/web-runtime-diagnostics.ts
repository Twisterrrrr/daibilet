import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

const channel = 'http.server.request.start';
const key = Symbol.for('daibilet.web-runtime-diagnostics.v1');
const shared = globalThis as typeof globalThis & { [key]?: () => void };

type Options = {
  env?: NodeJS.ProcessEnv;
  intervalMs?: number;
  log?: (message: string) => void;
};

/**
 * One timer per real Node serving process, only after its first inbound HTTP
 * request. No URL/request content is read, and no listener remains after start.
 */
export function registerWebRuntimeDiagnostics({
  env = process.env, intervalMs = 60_000, log = console.info,
}: Options = {}): (() => void) | undefined {
  if (env.NODE_ENV !== 'production' || env.NEXT_RUNTIME !== 'nodejs' ||
      env.NEXT_PHASE === 'phase-production-build') return;
  if (shared[key]) return shared[key];

  let timer: ReturnType<typeof setInterval> | undefined;
  let histogram: ReturnType<typeof monitorEventLoopDelay> | undefined;
  let waiting = true;
  let stopped = false;

  const start = () => {
    if (stopped || !waiting) return;
    waiting = false;
    unsubscribe(channel, start);

    histogram = monitorEventLoopDelay({ resolution: 20 });
    histogram.enable();
    let previousElu = performance.eventLoopUtilization();
    let lastSample = performance.now();
    timer = setInterval(() => {
      try {
        const now = performance.now();
        const memory = process.memoryUsage();
        const elu = performance.eventLoopUtilization(previousElu);
        previousElu = performance.eventLoopUtilization();
        const h = histogram!;
        log('[web-runtime-diagnostics] ' + JSON.stringify({
          atUtc: new Date().toISOString(),
          pid: process.pid,
          rss: memory.rss,
          heapUsed: memory.heapUsed,
          heapTotal: memory.heapTotal,
          external: memory.external,
          arrayBuffers: memory.arrayBuffers,
          intervalActualMs: Math.round(now - lastSample),
          eventLoopUtilization: Number(elu.utilization.toFixed(4)),
          eventLoopDelay: {
            p50_ms: Number((h.percentile(50) / 1e6).toFixed(1)),
            p95_ms: Number((h.percentile(95) / 1e6).toFixed(1)),
            p99_ms: Number((h.percentile(99) / 1e6).toFixed(1)),
            max_ms: Number((h.max / 1e6).toFixed(1)),
          },
        }));
        lastSample = now;
      } catch {
        // Diagnostics must never change request behavior or output arbitrary errors.
      } finally {
        histogram?.reset();
      }
    }, intervalMs);
    timer.unref();
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (waiting) unsubscribe(channel, start);
    if (timer) clearInterval(timer);
    histogram?.disable();
    if (shared[key] === stop) delete shared[key];
  };
  shared[key] = stop;
  subscribe(channel, start);
  return stop;
}
