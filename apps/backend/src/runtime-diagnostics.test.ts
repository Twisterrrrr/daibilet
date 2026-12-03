import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { startRuntimeDiagnostics } from './runtime-diagnostics.js';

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
