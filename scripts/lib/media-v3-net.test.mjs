import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createBreaker,
  createHttpCache,
  createLimiter,
  fetchJsonWithRetry,
  parseRetryAfter,
} from './media-v3-net.mjs';

function mockResponse({ status = 200, body = {}, headers = {} }) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
  };
}

test('parseRetryAfter handles seconds and HTTP dates', () => {
  assert.equal(parseRetryAfter('2'), 2000);
  assert.equal(parseRetryAfter(null), null);
  assert.equal(parseRetryAfter(''), null);
  const now = Date.parse('2026-12-24T10:00:00Z');
  assert.equal(parseRetryAfter('Thu, 24 Dec 2026 10:00:05 GMT', now), 5000);
});

test('fetchJsonWithRetry retries 5xx with exponential backoff', async () => {
  const calls = [];
  const sleeps = [];
  const responses = [
    mockResponse({ status: 500 }),
    mockResponse({ status: 503 }),
    mockResponse({ status: 200, body: { ok: true } }),
  ];
  const json = await fetchJsonWithRetry('https://example.test/x', {
    fetchImpl: async (url) => {
      calls.push(url);
      return responses.shift();
    },
    sleep: async (ms) => sleeps.push(ms),
    baseDelayMs: 100,
    retries: 2,
  });
  assert.deepEqual(json, { ok: true });
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [100, 200]);
});

test('fetchJsonWithRetry honours Retry-After on 429', async () => {
  const sleeps = [];
  let call = 0;
  const json = await fetchJsonWithRetry('https://example.test/x', {
    fetchImpl: async () => {
      call += 1;
      return call === 1
        ? mockResponse({ status: 429, headers: { 'retry-after': '3' } })
        : mockResponse({ status: 200, body: { ok: 1 } });
    },
    sleep: async (ms) => sleeps.push(ms),
    retries: 2,
  });
  assert.deepEqual(json, { ok: 1 });
  assert.deepEqual(sleeps, [3000]);
});

test('fetchJsonWithRetry does not sleep on a huge Retry-After (daily quota)', async () => {
  const sleeps = [];
  await assert.rejects(
    () =>
      fetchJsonWithRetry('https://example.test/x', {
        fetchImpl: async () => mockResponse({ status: 429, headers: { 'retry-after': '3600' } }),
        sleep: async (ms) => sleeps.push(ms),
        retries: 2,
      }),
    /429/,
  );
  assert.deepEqual(sleeps, [], 'must not wait for an hour');
});

test('fetchJsonWithRetry does not retry 404', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      fetchJsonWithRetry('https://example.test/x', {
        fetchImpl: async () => {
          calls += 1;
          return mockResponse({ status: 404 });
        },
        sleep: async () => {},
      }),
    /HTTP 404/,
  );
  assert.equal(calls, 1);
});

test('fetchJsonWithRetry retries network failures', async () => {
  let calls = 0;
  const json = await fetchJsonWithRetry('https://example.test/x', {
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new Error('fetch failed');
      return mockResponse({ status: 200, body: { ok: 2 } });
    },
    sleep: async () => {},
    retries: 1,
  });
  assert.deepEqual(json, { ok: 2 });
  assert.equal(calls, 2);
});

test('createHttpCache stores hits, misses and honours ttl', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-v3-cache-'));
  let now = 1_000_000;
  const cache = createHttpCache({ dir, ttlMs: 1000, now: () => now });
  assert.equal(cache.get('https://example.test/a'), null);
  cache.set('https://example.test/a', { body: { x: 1 } });
  const hit = cache.get('https://example.test/a');
  assert.deepEqual(hit.body, { x: 1 });
  assert.equal(cache.stats.hits, 1);
  now += 2000;
  assert.equal(cache.get('https://example.test/a'), null, 'expired entry is a miss');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('createLimiter respects maxConcurrent', async () => {
  const limiter = createLimiter({ maxConcurrent: 1, minIntervalMs: 0, sleep: async () => {} });
  let active = 0;
  let peak = 0;
  const task = async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
  };
  await Promise.all([limiter.run(task), limiter.run(task), limiter.run(task)]);
  assert.equal(peak, 1);
});

test('createBreaker opens after repeated failures and recovers', () => {
  let now = 0;
  const breaker = createBreaker({ failureThreshold: 2, cooldownMs: 1000, now: () => now });
  breaker.failure('commons');
  assert.equal(breaker.isOpen('commons'), false);
  breaker.failure('commons');
  assert.equal(breaker.isOpen('commons'), true);
  now += 1500;
  assert.equal(breaker.isOpen('commons'), false);
  breaker.success('commons');
  assert.equal(breaker.snapshot().commons.failures, 0);
});
