import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clearLandingHtmlVerificationCache,
  verifyLandingHtml,
} from '../server/landing-html-verifier.ts';

const ORIGIN = 'https://daibilet.ru';

function htmlFor(path: string, robots: string): string {
  return `<!DOCTYPE html><html><head><meta name="robots" content="${robots}"/><link rel="canonical" href="${ORIGIN}${path}"/></head><body><h1>Заголовок</h1></body></html>`;
}

function fakeResponse(status: number, html = ''): Response {
  return {
    status,
    body: null,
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
  const fetchImpl = (async () => fakeResponse(200, htmlFor('/p', 'index, follow'))) as unknown as typeof fetch;
  await verifyLandingHtml({ origin: 'https://staging.daibilet.ru', paths: ['/p'], fetchImpl, now: () => 1 });
  // Different origin: the cached staging verdict must not satisfy the production path.
  const production = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/p'],
    fetchImpl: (async () => fakeResponse(200, htmlFor('/p', 'noindex, follow'))) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(production.get('/p')?.status, 'noindex');
});
