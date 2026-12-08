import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { classifyRouteGroup, isRuntimeDiagnosticsEnabled, startRuntimeDiagnostics } from './runtime-diagnostics.js';

test('runtime diagnostics can be disabled through its environment switch', () => {
  assert.equal(isRuntimeDiagnosticsEnabled('0'), false);
  assert.equal(isRuntimeDiagnosticsEnabled('false'), false);
  assert.equal(isRuntimeDiagnosticsEnabled('off'), false);
  assert.equal(isRuntimeDiagnosticsEnabled('1'), true);
  assert.equal(isRuntimeDiagnosticsEnabled(''), true);
});

test('public requests are counted by fixed route groups without retaining path details', () => {
  assert.equal(classifyRouteGroup('/api/public/home'), 'api_catalog');
  assert.equal(classifyRouteGroup('/api/public/events'), 'api_catalog');
  assert.equal(classifyRouteGroup('/api/public/events/event-slug'), 'api_event_pdp');
  assert.equal(classifyRouteGroup('/api/public/events/freshness'), 'api_other');
  assert.equal(classifyRouteGroup('/api/public/cities/city-slug'), 'api_cities');
  assert.equal(classifyRouteGroup('/api/public/destinations'), 'api_cities');
  assert.equal(classifyRouteGroup('/api/public/venues/venue-slug'), 'api_venues');
  assert.equal(classifyRouteGroup('/api/public/search/results'), 'api_search');
  assert.equal(classifyRouteGroup('/api/public/articles/article-slug'), 'api_other');
});

test('runtime diagnostics emits bounded memory, event-loop, CPU, request and cache aggregates only', async () => {
  const server = new EventEmitter();
  const response = new EventEmitter();
  const lines: string[] = [];
  const stop = startRuntimeDiagnostics({
    server,
    intervalMs: 10,
    getCacheSizes: () => ({ publicCatalogSessions: 123 }),
    log: (line) => lines.push(line),
  });
  server.emit('request', { url: '/api/admin/event-pages/venue-101/publish?token=must-not-be-logged', body: 'private body' }, response);
  try {
    await new Promise((resolve) => setTimeout(resolve, 35));
  } finally {
    stop();
    response.emit('close');
  }
  assert.ok(lines.length >= 1);
  const line = lines[0] ?? '';
  assert.match(line, /"rss":\d+/);
  assert.match(line, /"heapUsed":\d+/);
  assert.match(line, /"external":\d+/);
  assert.match(line, /"arrayBuffers":\d+/);
  assert.match(line, /"eventLoopDelay":/);
  assert.match(line, /"eventLoopUtilization":/);
  assert.match(line, /"cpuUserMicros":\d+/);
  assert.match(line, /"activeRequests":1/);
  assert.match(line, /"routeGroups":\{"api_admin":1\}/);
  assert.match(line, /"publicCatalogSessions":123/);
  assert.doesNotMatch(lines.join('\n'), /venue-101|private|token=|must-not-be-logged/);
});

test('cache metric collection failure is contained and does not throw from the interval', async () => {
  const server = new EventEmitter();
  const lines: string[] = [];
  const stop = startRuntimeDiagnostics({
    server,
    intervalMs: 10,
    getCacheSizes: () => { throw new Error('private details omitted'); },
    log: (line) => lines.push(line),
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 25));
  } finally {
    stop();
  }
  assert.match(lines[0] || '', /collection_failed=Error/);
  assert.doesNotMatch(lines.join('\n'), /private details omitted/);
});

test('real HTTP completion times include synchronous work and do not log request content', async () => {
  const { createServer, get } = await import('node:http');
  const { once } = await import('node:events');
  const { performance } = await import('node:perf_hooks');
  const lines: string[] = [];
  const server = createServer((_request, response) => {
    const until = performance.now() + 45;
    while (performance.now() < until) { /* deliberate local event-loop stall */ }
    response.end('ok');
  });
  const stop = startRuntimeDiagnostics({
    server,
    intervalMs: 20,
    getCacheSizes: () => ({}),
    getPoolMetrics: () => ({ legacy: { total: 3, idle: 0, waiting: 2 }, prisma: null }),
    log: (line) => lines.push(line),
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await new Promise<void>((resolve, reject) => {
      get('http://127.0.0.1:' + address.port + '/api/public/venues/not-a-metric?key=private-token', (response) => {
        response.on('error', reject);
        response.on('end', resolve);
        response.resume();
      }).on('error', reject);
    });
    const until = performance.now() + 1500;
    while (!lines.some((line) => line.includes('"completed":1')) && performance.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const line = lines.find((entry) => entry.includes('"completed":1'));
    assert.ok(line);
    const report = JSON.parse(line.slice(line.indexOf('{')));
    assert.ok(report.requestDurations.api_venues.maxMs >= 40);
    assert.equal(report.requestDurations.api_venues.aborted, 0);
    assert.equal(report.peakActiveRequests, 1);
    assert.equal(report.activeRequests, 0);
    assert.equal(report.pools.legacy.waiting, 2);
    assert.equal(report.poolPeakWaiting.legacy, 2);
    assert.ok(Object.hasOwn(report.eventLoopDelay, 'max_ms'));
    assert.ok(Object.hasOwn(report.gc, 'majorCount'));
    assert.doesNotMatch(lines.join('\n'), /not-a-metric|private-token/);
  } finally {
    stop();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('aborts are counted once; unavailable pools are not zero-filled', async () => {
  const server = new EventEmitter();
  const lines: string[] = [];
  const response = new EventEmitter();
  const stop = startRuntimeDiagnostics({
    server, intervalMs: 10, getCacheSizes: () => ({}),
    getPoolMetrics: () => { throw new Error('private connection details'); },
    log: (line) => lines.push(line),
  });
  try {
    server.emit('request', { url: '/api/health' }, response);
    response.emit('close');
    response.emit('finish');
    const deadline = Date.now() + 1000;
    while (!lines.length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    const line = lines[0] || '';
    assert.match(line, /"api_health":\{"completed":0,"aborted":1,/);
    assert.match(line, /"pools":\{\}/);
    assert.match(line, /"activeRequests":0/);
    assert.doesNotMatch(line, /private connection/);
  } finally {
    stop();
  }
  assert.equal(server.listenerCount('request'), 0);
});


test('forced local GC is reported without retaining entries', { skip: typeof globalThis.gc !== 'function' }, async () => {
  const server = new EventEmitter();
  const lines: string[] = [];
  const stop = startRuntimeDiagnostics({
    server, intervalMs: 20, getCacheSizes: () => ({}), log: (line) => lines.push(line),
  });
  try {
    globalThis.gc?.();
    const deadline = Date.now() + 1500;
    let major = 0;
    while (Date.now() < deadline) {
      major = lines.reduce((sum, line) => sum + (JSON.parse(line.slice(line.indexOf('{'))).gc.majorCount || 0), 0);
      if (major) break;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    assert.ok(major > 0);
  } finally {
    stop();
  }
});
test('reports still-active fixed groups across windows and captures a multi-second loop stall', async () => {
  const server = new EventEmitter();
  const response = new EventEmitter();
  const reports: Array<{ activeRouteGroups: Record<string, number>; eventLoopDelay: { max_ms: number }; requestDurations: Record<string, { completed: number }> }> = [];
  const stop = startRuntimeDiagnostics({
    server, intervalMs: 100, getCacheSizes: () => ({}),
    log(line) {
      if (line.startsWith('[api-runtime-diagnostics] {')) reports.push(JSON.parse(line.slice(line.indexOf('{'))));
    },
  });
  async function until(predicate: () => boolean) {
    const deadline = performance.now() + 2500;
    while (!predicate() && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(predicate());
  }
  try {
    server.emit('request', { url: '/api/public/venues/private-path?token=private' }, response);
    await until(() => reports.some((report) => report.activeRouteGroups.api_venues === 1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    const start = performance.now();
    while (performance.now() - start < 2200) { /* deliberate stall, isolated test */ }
    await until(() => reports.some((report) => report.eventLoopDelay.max_ms >= 2000));
    const max = Math.max(...reports.map((report) => report.eventLoopDelay.max_ms));
    console.info('isolated stall requested_ms=2200 measured_max_ms=' + max);
    assert.ok(max <= 2750, 'isolated stall max was ' + max + 'ms');
    response.emit('finish');
    response.emit('close');
    await until(() => reports.some((report) => report.requestDurations.api_venues?.completed === 1 && !report.activeRouteGroups.api_venues));
    assert.doesNotMatch(JSON.stringify(reports), /private-path|token=private/);
  } finally {
    stop();
  }
});
