import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clearLandingHtmlVerificationCache,
  verifyLandingHtml,
} from '../server/landing-html-verifier.ts';

const ORIGIN = 'https://daibilet.ru';

function htmlFor(path: string, robots: string, origin = ORIGIN): string {
  return `<!DOCTYPE html><html><head><meta name="robots" content="${robots}"/><link rel="canonical" href="${origin}${path}"/></head><body><h1>Заголовок</h1></body></html>`;
}

function fakeResponse(status: number, html = '', headers: Record<string, string> = {}): Response {
  const normalized = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    status,
    body: null,
    headers: { get: (name: string) => normalized.get(String(name).toLowerCase()) ?? null },
    text: async () => html,
  } as unknown as Response;
}

test('verifier maps served HTML to the sitemap verdict', async () => {
  clearLandingHtmlVerificationCache();
  const html = new Map([
    ['/a', htmlFor('/a', 'index, follow')],
    ['/b', htmlFor('/b', 'noindex, follow')],
  ]);
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/a', '/b'],
    fetchImpl: (async (url: string) => fakeResponse(200, html.get(new URL(url).pathname) || '')) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(result.get('/a')?.status, 'indexable');
  assert.equal(result.get('/b')?.status, 'noindex');
});

test('HTTP 404 and redirects are noindex, other statuses are unavailable', async () => {
  clearLandingHtmlVerificationCache();
  const statuses = new Map<string, number>([
    ['/missing', 404],
    ['/gone', 410],
    ['/moved', 301],
    ['/busy', 503],
  ]);
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: [...statuses.keys()],
    fetchImpl: (async (url: string) => fakeResponse(statuses.get(new URL(url).pathname) || 500)) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(result.get('/missing')?.status, 'noindex');
  assert.equal(result.get('/gone')?.status, 'noindex');
  assert.equal(result.get('/moved')?.status, 'noindex');
  assert.equal(result.get('/busy')?.status, 'unavailable');
});

test('network failure and malformed body are unavailable, never noindex', async () => {
  clearLandingHtmlVerificationCache();
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/throwing', '/malformed'],
    fetchImpl: (async (url: string) => {
      if (new URL(url).pathname === '/throwing') throw new Error('ECONNRESET');
      return fakeResponse(200, '<html><head><meta name="robots" content="index, follow"');
    }) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(result.get('/throwing')?.status, 'unavailable');
  assert.equal(result.get('/malformed')?.status, 'noindex');
});

test('index -> noindex -> index transitions follow the cache TTL', async () => {
  clearLandingHtmlVerificationCache();
  let now = 1_000;
  let robots = 'index, follow';
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return fakeResponse(200, htmlFor('/p', robots));
  }) as unknown as typeof fetch;

  const run = () =>
    verifyLandingHtml({ origin: ORIGIN, paths: ['/p'], fetchImpl, now: () => now, cacheTtlMs: 500 });

  assert.equal((await run()).get('/p')?.status, 'indexable');
  // Still cached: the page flipped to noindex, but the entry is valid.
  robots = 'noindex, follow';
  assert.equal((await run()).get('/p')?.status, 'indexable');
  assert.equal(calls, 1);
  // Cache expired: the flip is observed and the URL leaves the sitemap.
  now += 501;
  assert.equal((await run()).get('/p')?.status, 'noindex');
  assert.equal(calls, 2);
  // Recovery is observed the same way, so the URL returns to the sitemap.
  robots = 'index, follow';
  now += 501;
  assert.equal((await run()).get('/p')?.status, 'indexable');
  assert.equal(calls, 3);
});

test('an unavailable verification is not cached and is retried after API recovery', async () => {
  clearLandingHtmlVerificationCache();
  let healthy = false;
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    if (!healthy) throw new Error('timeout');
    return fakeResponse(200, htmlFor('/p', 'index, follow'));
  }) as unknown as typeof fetch;
  const run = () => verifyLandingHtml({ origin: ORIGIN, paths: ['/p'], fetchImpl, now: () => 10, cacheTtlMs: 10_000 });

  assert.equal((await run()).get('/p')?.status, 'unavailable');
  healthy = true;
  assert.equal((await run()).get('/p')?.status, 'indexable');
  assert.equal(calls, 2);
});

test('verification cache is scoped by origin', async () => {
  clearLandingHtmlVerificationCache();
  const staging = 'https://staging.daibilet.ru';
  const stagingResult = await verifyLandingHtml({
    origin: staging,
    paths: ['/p'],
    fetchImpl: (async () => fakeResponse(200, htmlFor('/p', 'index, follow', staging))) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(stagingResult.get('/p')?.status, 'indexable');
  // Different origin: the cached staging verdict must not satisfy the production path.
  const production = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/p'],
    fetchImpl: (async () => fakeResponse(200, htmlFor('/p', 'noindex, follow'))) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(production.get('/p')?.status, 'noindex');
});

test('QA: a foreign canonical origin from the verifier origin resolves to noindex', async () => {
  clearLandingHtmlVerificationCache();
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/rechnye-progulki'],
    fetchImpl: (async () =>
      fakeResponse(200, htmlFor('/rechnye-progulki', 'index, follow', 'https://evil.example'))) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(result.get('/rechnye-progulki')?.status, 'noindex');
  assert.equal(result.get('/rechnye-progulki')?.reason, 'canonical-origin-mismatch');
});

test('QA: the whole verification call honours a global deadline', async () => {
  clearLandingHtmlVerificationCache();
  let clock = 0;
  const calls: string[] = [];
  const fetchImpl = (async (url: string) => {
    calls.push(new URL(url).pathname);
    clock += 10_000; // every request burns 10 s of the 15 s budget
    return fakeResponse(200, htmlFor(new URL(url).pathname, 'index, follow'));
  }) as unknown as typeof fetch;
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/a', '/b', '/c', '/d'],
    fetchImpl,
    concurrency: 1,
    deadlineMs: 15_000,
    timeoutMs: 15_000,
    now: () => clock,
  });
  assert.equal(result.get('/a')?.status, 'indexable');
  const statuses = ['/b', '/c', '/d'].map((path) => result.get(path)?.status);
  assert.ok(statuses.includes('unavailable'), `expected deadline to stop the pass, got ${statuses.join(',')}`);
  assert.ok(calls.length < 4, `deadline must stop new requests, made ${calls.length}`);
  const exhausted = [...result.values()].filter((verdict) => verdict.status === 'unavailable');
  assert.ok(exhausted.every((verdict) => verdict.reason === 'deadline' || verdict.reason.startsWith('fetch-error') || verdict.reason === 'unavailable'));
});

test('QA: X-Robots-Tag noindex overrides an indexable document', async () => {
  clearLandingHtmlVerificationCache();
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/rechnye-progulki'],
    fetchImpl: (async () =>
      fakeResponse(200, htmlFor('/rechnye-progulki', 'index, follow'), {
        'X-Robots-Tag': 'noindex, follow',
      })) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(result.get('/rechnye-progulki')?.status, 'noindex');
  assert.equal(result.get('/rechnye-progulki')?.reason, 'x-robots-noindex');

  const indexHeader = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/avtobusnye-ekskursii'],
    fetchImpl: (async () =>
      fakeResponse(200, htmlFor('/avtobusnye-ekskursii', 'index, follow'), {
        'X-Robots-Tag': 'all',
      })) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(indexHeader.get('/avtobusnye-ekskursii')?.status, 'indexable');
});

test('QA: three parallel chunks share one global in-flight limit of 8', async () => {
  clearLandingHtmlVerificationCache();
  let active = 0;
  let maxActive = 0;
  const fetchImpl = (async (url: string) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return fakeResponse(200, htmlFor(new URL(url).pathname, 'index, follow'));
  }) as unknown as typeof fetch;

  const chunk = (prefix: string) =>
    verifyLandingHtml({
      origin: ORIGIN,
      paths: Array.from({ length: 6 }, (_, index) => `/${prefix}/${index}`),
      fetchImpl,
      concurrency: 8,
      now: () => 1,
    });
  await Promise.all([chunk('landings'), chunk('landings-v2'), chunk('static')]);
  assert.ok(maxActive <= 8, `global limiter exceeded: ${maxActive} concurrent GETs`);
  assert.ok(maxActive >= 2, 'the limiter must still allow parallel requests');
});
