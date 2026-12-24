import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decideLandingHtmlIndexability,
  readRobotsMetas,
} from './landing-html-indexability.ts';
import { LandingSitemapUnavailableError } from './landing-sitemap-gate.ts';
import {
  buildCitiesSitemapEntries,
  buildLandingSitemapV2Chunk,
  buildLandingsSitemapChunk,
  buildStaticSitemapChunk,
  CityEditorialLookupError,
} from './sitemap-data.ts';
import {
  clearLandingHtmlVerificationCache,
  verifyLandingHtml,
} from '../server/landing-html-verifier.ts';

/**
 * DOT / independent QA repro set (2026-12-22 + follow-up review 2026-12-23):
 * the sitemap must follow the HTML the site serves on one generation cut, and
 * Googlebot-specific robots, stale/no-cache 304, 503 and the shared deadline
 * must all fail closed.
 */

const ORIGIN = 'https://daibilet.ru';
const SIX = [
  '/aktivnyj-otdyh',
  '/vypusknye',
  '/improv-i-tribyut/ekaterinburg',
  '/novyj-god/moscow',
  '/kontserty/moscow',
  '/detyam-i-semyam/moscow',
] as const;

function htmlFor(path: string, robots = 'index, follow', origin = ORIGIN): string {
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

test('DOT: Googlebot-specific robots meta and X-Robots-Tag are binding', () => {
  const meta = `<meta name="robots" content="index, follow"/><meta name="googlebot" content="noindex, follow"/>`;
  const html = `<!DOCTYPE html><html><head>${meta}<link rel="canonical" href="${ORIGIN}/rechnye-progulki"/></head><body><h1>Речные прогулки</h1></body></html>`;
  assert.deepEqual(readRobotsMetas(html), ['index, follow', 'noindex, follow']);
  const verdict = decideLandingHtmlIndexability({ path: '/rechnye-progulki', origin: ORIGIN, html });
  assert.equal(verdict.status, 'noindex');
  assert.equal(verdict.reason, 'robots-noindex');

  const googlebotOnly = decideLandingHtmlIndexability({
    path: '/rechnye-progulki',
    origin: ORIGIN,
    html: htmlFor('/rechnye-progulki').replace(
      '<meta name="robots" content="index, follow"/>',
      '<meta name="robots" content="index, follow"/><meta name="googlebot-news" content="noindex"/>',
    ),
  });
  assert.equal(googlebotOnly.status, 'noindex');
});

test('DOT: conflicting canonicals fail closed', () => {
  const html = htmlFor('/rechnye-progulki').replace(
    '</head>',
    `<link rel="canonical" href="${ORIGIN}/other"/></head>`,
  );
  const verdict = decideLandingHtmlIndexability({ path: '/rechnye-progulki', origin: ORIGIN, html });
  assert.equal(verdict.status, 'noindex');
  assert.equal(verdict.reason, 'multiple-canonical');
});

test('DOT: X-Robots-Tag googlebot directives make a 200 page noindex', async () => {
  clearLandingHtmlVerificationCache();
  for (const header of ['googlebot: noindex', 'googlebot:noindex', 'noindex', 'none']) {
    const result = await verifyLandingHtml({
      origin: ORIGIN,
      paths: ['/rechnye-progulki'],
      fetchImpl: (async () =>
        fakeResponse(200, htmlFor('/rechnye-progulki'), { 'X-Robots-Tag': header })) as unknown as typeof fetch,
      now: () => 1,
    });
    assert.equal(result.get('/rechnye-progulki')?.status, 'noindex', header);
    assert.equal(result.get('/rechnye-progulki')?.reason, 'x-robots-noindex', header);
  }
});

test('DOT: a 304 from a stale or no-cache representation is not proof of indexable HTML', async () => {
  const staleCases: Array<Record<string, string>> = [
    { etag: '"v1"', 'x-nextjs-cache': 'STALE' },
    { etag: '"v1"', 'cache-control': 'no-cache' },
    { etag: '"v1"', 'cache-control': 'no-store' },
    { etag: '"v1"', age: '120' },
  ];
  for (const staleHeaders of staleCases) {
    clearLandingHtmlVerificationCache();
    let calls = 0;
    let mode: 'index' | 'stale304' | 'noindex' = 'index';
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      const headers = (init?.headers || {}) as Record<string, string>;
      calls += 1;
      if (mode === 'stale304' && headers['if-none-match']) {
        return fakeResponse(304, '', staleHeaders);
      }
      if (mode === 'noindex') return fakeResponse(200, htmlFor(path, 'noindex, follow'), { etag: '"v2"' });
      return fakeResponse(200, htmlFor(path), { etag: '"v1"' });
    }) as unknown as typeof fetch;
    const run = () => verifyLandingHtml({ origin: ORIGIN, paths: ['/rechnye-progulki'], fetchImpl, now: () => 1 });

    assert.equal((await run()).get('/rechnye-progulki')?.status, 'indexable');
    // The conditional answer is 304 but from a stale/no-cache representation:
    // the verifier must re-read the document without conditionals.
    mode = 'stale304';
    assert.equal((await run()).get('/rechnye-progulki')?.status, 'indexable');
    assert.equal(calls, 3, 'a stale 304 requires one fresh unconditional GET');
    // When the fresh answer says noindex, the URL is not emitted.
    mode = 'noindex';
    const result = await run();
    assert.equal(result.get('/rechnye-progulki')?.status, 'noindex');
  }
});

test('DOT: a 304 without any cached proof or a second 304 is unavailable, never indexable', async () => {
  clearLandingHtmlVerificationCache();
  let calls = 0;
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/rechnye-progulki'],
    fetchImpl: (async () => {
      calls += 1;
      return fakeResponse(304, '', { etag: '"v1"' });
    }) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(result.get('/rechnye-progulki')?.status, 'unavailable');
  assert.equal(result.get('/rechnye-progulki')?.reason, 'unproven-304');
  assert.equal(calls, 2, 'a 304 without cached state is re-read unconditionally once');
});

test('DOT: 503 never falls back to a previously verified indexable state', async () => {
  clearLandingHtmlVerificationCache();
  let mode: 'index' | '503' | '304' = 'index';
  let calls = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const headers = (init?.headers || {}) as Record<string, string>;
    calls += 1;
    if (mode === '503') return fakeResponse(503, '<html><body>Service Unavailable</body></html>');
    if (mode === '304') return fakeResponse(304, '', { etag: '"v1"' });
    void headers;
    return fakeResponse(200, htmlFor(new URL(url).pathname), { etag: '"v1"' });
  }) as unknown as typeof fetch;
  const run = () => verifyLandingHtml({ origin: ORIGIN, paths: ['/rechnye-progulki'], fetchImpl, now: () => 1 });

  assert.equal((await run()).get('/rechnye-progulki')?.status, 'indexable');
  mode = '503';
  calls = 0;
  const failed = await run();
  assert.equal(failed.get('/rechnye-progulki')?.status, 'unavailable');
  assert.equal(failed.get('/rechnye-progulki')?.reason, 'http-503');
  // The old state was discarded: even a later 304 cannot resurrect indexable.
  mode = '304';
  const afterFailure = await run();
  assert.equal(afterFailure.get('/rechnye-progulki')?.status, 'unavailable');
  assert.ok(calls >= 2);
  // Recovery with a fresh 200 body is observed immediately.
  mode = 'index';
  assert.equal((await run()).get('/rechnye-progulki')?.status, 'indexable');
});

test('DOT: deadline is honoured without a 1s floor and a request never outlives it', async () => {
  clearLandingHtmlVerificationCache();
  const slowFetch = (async (_url: string, init?: RequestInit) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 300);
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new Error('aborted'));
      });
    });
    return fakeResponse(200, htmlFor('/p'));
  }) as unknown as typeof fetch;

  // deadlineMs < 1000 used to be floored to 1000ms, accepting a 300ms answer.
  const floored = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/p'],
    fetchImpl: slowFetch,
    deadlineMs: 150,
    timeoutMs: 5_000,
    now: () => Date.now(),
  });
  assert.equal(floored.get('/p')?.status, 'unavailable');
  assert.equal(floored.get('/p')?.reason, 'deadline');

  // The per-request timeout used to have a 500ms floor: with a 120ms budget
  // the abort must happen near the budget, not at 500ms.
  clearLandingHtmlVerificationCache();
  const startedAt = Date.now();
  const aborted = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/p'],
    fetchImpl: slowFetch,
    deadlineMs: 120,
    timeoutMs: 5_000,
    now: () => Date.now(),
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(aborted.get('/p')?.status, 'unavailable');
  assert.ok(elapsed < 400, `request outlived the 120ms deadline: ${elapsed}ms`);
});

test('DOT: three sitemap chunks agree with served HTML on one generation cut', async () => {
  clearLandingHtmlVerificationCache();
  const generation: { robots: Record<string, string>; version: number } = {
    robots: Object.fromEntries(SIX.map((path) => [path, 'noindex, follow'])),
    version: 1,
  };
  const fetchImpl = (async (url: string) => {
    const path = new URL(url).pathname.replace(/\/$/, '') || '/';
    const robots = generation.robots[path] || 'index, follow';
    return fakeResponse(200, htmlFor(path, robots), { etag: `"v${generation.version}-${path}"` });
  }) as unknown as typeof fetch;
  const verify = (paths: readonly string[], origin: string) =>
    verifyLandingHtml({ origin, paths, fetchImpl, now: () => 1 });

  const staticChunk = await buildStaticSitemapChunk({
    intentCandidates: [
      { path: '/podborki/na-vyhodnye', codeIndexable: true },
      { path: '/podborki/besplatno/saint-petersburg', codeIndexable: true },
    ],
    verifyLandingHtml: verify,
  });
  const legacyChunk = await buildLandingsSitemapChunk({
    legacyIndexable: async () => true,
    verifyLandingHtml: verify,
  });
  const v2Chunk = await buildLandingSitemapV2Chunk({
    v2Providers: [
      { landingSlug: 'new-year', loadCandidates: async () => [{ citySlug: null, offers: 20 }, { citySlug: 'moscow', offers: 20 }] },
      { landingSlug: 'concerts-genre', loadCandidates: async () => [{ citySlug: null, offers: 20 }, { citySlug: 'moscow', offers: 20 }] },
      { landingSlug: 'family-kids', loadCandidates: async () => [{ citySlug: null, offers: 20 }, { citySlug: 'moscow', offers: 20 }] },
    ],
    verifyLandingHtml: verify,
  });
  const allPaths = [
    ...staticChunk.entries,
    ...legacyChunk.entries,
    ...v2Chunk.entries,
  ].map((entry) => new URL(entry.url).pathname);
  for (const path of SIX) {
    assert.equal(allPaths.includes(path), false, `${path} must not be in any sitemap chunk`);
  }
  assert.ok(allPaths.includes('/podborki/na-vyhodnye'));
  assert.ok(allPaths.includes('/rechnye-progulki'), 'indexable counterexample stays in the legacy chunk');
  assert.ok(allPaths.includes('/kontserty'));
  assert.equal(allPaths.includes('/kontserty/moscow'), false);

  // index -> noindex -> index follows the served HTML immediately.
  generation.version = 2;
  generation.robots['/kontserty/moscow'] = 'index, follow';
  const recovered = await buildLandingSitemapV2Chunk({
    v2Providers: [
      { landingSlug: 'concerts-genre', loadCandidates: async () => [{ citySlug: 'moscow', offers: 20 }] },
    ],
    verifyLandingHtml: verify,
  });
  assert.ok(recovered.entries.some((entry) => new URL(entry.url).pathname === '/kontserty/moscow'));
  generation.version = 3;
  generation.robots['/kontserty/moscow'] = 'noindex, follow';
  const dropped = await buildLandingSitemapV2Chunk({
    v2Providers: [
      { landingSlug: 'concerts-genre', loadCandidates: async () => [{ citySlug: 'moscow', offers: 20 }] },
    ],
    verifyLandingHtml: verify,
  });
  assert.equal(dropped.entries.some((entry) => new URL(entry.url).pathname === '/kontserty/moscow'), false);
});

test('DOT: a chunk with an unproven URL fails closed and emits no partial sitemap', async () => {
  clearLandingHtmlVerificationCache();
  const fetchImpl = (async (url: string) => {
    const path = new URL(url).pathname;
    if (path === '/vypusknye') return fakeResponse(503, '<html><body>Service Unavailable</body></html>');
    return fakeResponse(200, htmlFor(path), { etag: `"v1-${path}"` });
  }) as unknown as typeof fetch;
  const verify = (paths: readonly string[], origin: string) =>
    verifyLandingHtml({ origin, paths, fetchImpl, now: () => 1 });

  await assert.rejects(
    () =>
      buildLandingsSitemapChunk({
        legacyIndexable: async () => true,
        verifyLandingHtml: verify,
      }),
    LandingSitemapUnavailableError,
  );
});

// ---------------------------------------------------------------------------
// Round 6 repro set (independent QA 2026-12-23)
// ---------------------------------------------------------------------------

test('DOT round 6: a 304 carrying X-Robots-Tag googlebot: noindex never reuses an indexable verdict', async () => {
  clearLandingHtmlVerificationCache();
  const path = '/rechnye-progulki';
  let phase: 'indexable' | 'noindex304' = 'indexable';
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    const headers = (init?.headers || {}) as Record<string, string>;
    if (phase === 'indexable' || !headers['if-none-match']) {
      return fakeResponse(200, htmlFor(path), { etag: '"v1"', 'cache-control': 'public, max-age=600' });
    }
    return fakeResponse(304, '', {
      etag: '"v1"',
      'x-robots-tag': 'googlebot: noindex',
      'cache-control': 'public, max-age=600',
    });
  }) as unknown as typeof fetch;

  const first = await verifyLandingHtml({ origin: ORIGIN, paths: [path], fetchImpl, now: () => 1 });
  assert.equal(first.get(path)?.status, 'indexable');

  phase = 'noindex304';
  const second = await verifyLandingHtml({ origin: ORIGIN, paths: [path], fetchImpl, now: () => 1 });
  assert.equal(second.get(path)?.status, 'noindex');
  assert.equal(second.get(path)?.reason, 'x-robots-noindex');
});

test('DOT round 6: an ambiguous 304 (foreign robots header or validator mismatch) does not prove indexability', async () => {
  clearLandingHtmlVerificationCache();
  const path = '/rechnye-progulki';
  let mode: 'index' | 'robots-header' | 'etag-mismatch' = 'index';
  let calls = 0;
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    calls += 1;
    const headers = (init?.headers || {}) as Record<string, string>;
    const conditional = Boolean(headers['if-none-match']);
    if (mode === 'index') {
      return fakeResponse(200, htmlFor(path), { etag: '"v1"', 'cache-control': 'public, max-age=600' });
    }
    if (conditional && mode === 'robots-header') {
      // A robots header on the 304 is ambiguous: the stored verdict cannot be trusted.
      return fakeResponse(304, '', { etag: '"v1"', 'x-robots-tag': 'all', 'cache-control': 'public, max-age=600' });
    }
    if (conditional && mode === 'etag-mismatch') {
      return fakeResponse(304, '', { etag: '"other"', 'cache-control': 'public, max-age=600' });
    }
    return fakeResponse(200, htmlFor(path, 'noindex, follow'), { etag: '"v2"', 'cache-control': 'public, max-age=600' });
  }) as unknown as typeof fetch;

  const run = () => verifyLandingHtml({ origin: ORIGIN, paths: [path], fetchImpl, now: () => 1 });
  assert.equal((await run()).get(path)?.status, 'indexable');

  mode = 'robots-header';
  calls = 0;
  const robotsHeader = await run();
  assert.equal(robotsHeader.get(path)?.status, 'noindex', 'an ambiguous 304 must fall back to the fresh 200 answer');
  assert.equal(calls, 2, 'ambiguous 304 must trigger an unconditional re-read');

  clearLandingHtmlVerificationCache();
  mode = 'index';
  await run();
  mode = 'etag-mismatch';
  calls = 0;
  const etagMismatch = await run();
  assert.equal(etagMismatch.get(path)?.status, 'noindex');
  assert.equal(calls, 2);
});

test('DOT round 6: the shared deadline covers body reading — 250 ms body with a 40 ms budget is cancelled, not awaited', async () => {
  clearLandingHtmlVerificationCache();
  const encoder = new TextEncoder();
  let cancelled = 0;
  const slowStreamResponse = () =>
    ({
      status: 200,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: () =>
            new Promise((resolve) =>
              setTimeout(() => resolve({ value: encoder.encode(htmlFor('/slow-body')), done: false }), 250),
            ),
          cancel: async () => {
            cancelled += 1;
          },
        }),
      },
      text: async () => '',
    }) as unknown as Response;
  const fetchImpl = (async () => slowStreamResponse()) as unknown as typeof fetch;

  const startedAt = Date.now();
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/slow-body'],
    fetchImpl,
    deadlineMs: 40,
    now: () => Date.now(),
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(result.get('/slow-body')?.status, 'unavailable');
  assert.equal(result.get('/slow-body')?.reason, 'deadline');
  assert.equal(cancelled, 1, 'the slow body reader must be cancelled at the deadline');
  assert.ok(elapsed < 150, `deadline must cancel the body read; waited ${elapsed} ms (must not wait 253 ms)`);

  // The `text()` path (no stream reader) is bounded the same way.
  clearLandingHtmlVerificationCache();
  const slowTextFetch = (async () =>
    ({
      status: 200,
      headers: { get: () => null },
      body: null,
      text: () => new Promise((resolve) => setTimeout(() => resolve(htmlFor('/slow-text')), 250)),
    }) as unknown as Response) as unknown as typeof fetch;
  const textStartedAt = Date.now();
  const textResult = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/slow-text'],
    fetchImpl: slowTextFetch,
    deadlineMs: 40,
    now: () => Date.now(),
  });
  assert.equal(textResult.get('/slow-text')?.status, 'unavailable');
  assert.equal(textResult.get('/slow-text')?.reason, 'deadline');
  assert.ok(Date.now() - textStartedAt < 150, 'a slow text() body must not outlive the deadline');
});

test('DOT round 7: a hanging reader.cancel() cannot outlive the shared deadline', async () => {
  clearLandingHtmlVerificationCache();
  let cancelCalled = 0;
  const response = {
    status: 200,
    headers: { get: () => null },
    body: {
      getReader: () => ({
        // The body never finishes and the cleanup hangs even longer.
        read: () => new Promise(() => {}),
        cancel: () => {
          cancelCalled += 1;
          return new Promise((resolve) => setTimeout(resolve, 200));
        },
      }),
    },
    text: async () => '',
  } as unknown as Response;
  const fetchImpl = (async () => response) as unknown as typeof fetch;

  const startedAt = Date.now();
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/slow-cancel'],
    fetchImpl,
    deadlineMs: 25,
    now: () => Date.now(),
  });
  const elapsed = Date.now() - startedAt;
  assert.equal(result.get('/slow-cancel')?.status, 'unavailable');
  assert.equal(result.get('/slow-cancel')?.reason, 'deadline');
  assert.equal(cancelCalled, 1, 'the body reader is still released');
  assert.ok(elapsed < 120, `a hanging cancel() must not stretch a 25 ms budget; took ${elapsed} ms`);
});

test('DOT round 6: the global in-flight budget also covers body reading', async () => {
  clearLandingHtmlVerificationCache();
  const encoder = new TextEncoder();
  let active = 0;
  let maxActive = 0;
  const fetchImpl = (async (url: string) => {
    const path = new URL(url).pathname;
    const payload = encoder.encode(htmlFor(path));
    return {
      status: 200,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: () =>
            new Promise((resolve) => {
              active += 1;
              maxActive = Math.max(maxActive, active);
              setTimeout(() => {
                active -= 1;
                resolve({ value: payload, done: false });
              }, 5);
            }),
          cancel: async () => {},
        }),
      },
      text: async () => '',
    } as unknown as Response;
  }) as unknown as typeof fetch;

  const chunk = (prefix: string) =>
    verifyLandingHtml({
      origin: ORIGIN,
      paths: Array.from({ length: 4 }, (_, index) => `/${prefix}/${index}`),
      fetchImpl,
      concurrency: 8,
      now: () => 1,
    });
  await Promise.all([chunk('landings'), chunk('landings-v2'), chunk('static')]);
  assert.ok(maxActive <= 8, `body reads exceeded the global budget: ${maxActive}`);
});

test('DOT round 6: a failed city editorial lookup fails the cities chunk closed (no generic city fallback)', async () => {
  const destinations = {
    generatedAt: '2026-12-23T00:00:00.000Z',
    destinations: [
      { slug: 'moscow', sourceSlug: 'moscow', name: 'Москва', type: 'city', events: 500, venues: 10, categories: [] },
    ],
  };
  await assert.rejects(
    () =>
      buildCitiesSitemapEntries({
        loadDestinations: async () => destinations as never,
        loadEditorial: async () => {
          throw new Error('pg unavailable');
        },
      }),
    CityEditorialLookupError,
  );
});

test('DOT round 6: a working editorial lookup keeps PDP paths and never swaps a city to the generic catalog', async () => {
  const updatedAt = new Date('2026-12-22T00:00:00.000Z');
  const editorial = new Map([
    ['moscow', { title: 'Москва', slug: 'moscow', sourceSlug: null, type: 'city' as const, status: 'PUBLISHED', isIndexable: true, canonicalPath: null, updatedAt }],
    ['kazan', { title: 'Казань', slug: 'kazan', sourceSlug: null, type: 'city' as const, status: 'REVIEW', isIndexable: false, canonicalPath: null, updatedAt }],
  ]);
  const destinations = {
    generatedAt: '2026-12-23T00:00:00.000Z',
    destinations: [
      { slug: 'moscow', sourceSlug: 'moscow', name: 'Москва', type: 'city', events: 500, venues: 10, categories: [] },
      { slug: 'kazan', sourceSlug: 'kazan', name: 'Казань', type: 'city', events: 200, venues: 5, categories: [] },
    ],
  };

  const entries = await buildCitiesSitemapEntries({
    loadDestinations: async () => destinations as never,
    loadEditorial: async () => editorial,
  });
  const paths = entries.map((item) => new URL(item.url).pathname);
  assert.ok(paths.includes('/cities/moscow'));
  assert.equal(paths.includes('/cities/kazan'), false, 'a REVIEW/not-indexable editorial city must not be emitted by the events heuristic');
  assert.ok(paths.includes('/places/c/kazan'), 'the city places catalog stays independent of the editorial noindex');
});


// ---------------------------------------------------------------------------
// QA 2026-12-24: a page whose H1 sits beyond the 262144-char cap
// ---------------------------------------------------------------------------

function hugeHtmlWithLateH1(): string {
  const padding = 'x'.repeat(300_000);
  return `<!DOCTYPE html><html><head><meta name="robots" content="index, follow"/><link rel="canonical" href="${ORIGIN}/huge"/></head><body><p>${padding}</p><h1>Заголовок</h1></body></html>`;
}

test('DOT round 8: an H1 beyond the prefix cap is truncation, not a missing-H1 noindex (text fallback)', async () => {
  clearLandingHtmlVerificationCache();
  const html = hugeHtmlWithLateH1();
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/huge'],
    fetchImpl: (async () => fakeResponse(200, html)) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(result.get('/huge')?.status, 'unavailable');
  assert.equal(result.get('/huge')?.reason, 'truncated-html');
});

test('DOT round 8: an H1 beyond the prefix cap is truncation, not a missing-H1 noindex (stream)', async () => {
  clearLandingHtmlVerificationCache();
  const html = hugeHtmlWithLateH1();
  const encoder = new TextEncoder();
  const chunks = [html.slice(0, 150_000), html.slice(150_000)];
  const streamResponse = {
    status: 200,
    headers: { get: () => null },
    body: {
      getReader: () => {
        let index = 0;
        return {
          read: async () =>
            index < chunks.length
              ? { value: encoder.encode(chunks[index++]), done: false }
              : { value: undefined, done: true },
          cancel: async () => {},
        };
      },
    },
    text: async () => '',
  } as unknown as Response;
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/huge-stream'],
    fetchImpl: (async () => streamResponse) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(result.get('/huge-stream')?.status, 'unavailable');
  assert.equal(result.get('/huge-stream')?.reason, 'truncated-html');
});

test('DOT round 9: exactly 262144 chars without </html> is truncation, not a missing-H1 noindex', async () => {
  clearLandingHtmlVerificationCache();
  const head = `<!DOCTYPE html><html><head><meta name="robots" content="index, follow"/><link rel="canonical" href="${ORIGIN}/cap"/></head><body><p>`;
  const tail = '</p><h1>Заголовок</h1>';
  const html = `${head}${'x'.repeat(262_144 - head.length)}`;
  assert.equal(html.length, 262_144);
  assert.equal(html.includes(tail), false);
  const encoder = new TextEncoder();
  const streamResponse = {
    status: 200,
    headers: { get: () => null },
    body: {
      getReader: () => {
        let sent = false;
        return {
          read: async () => {
            if (sent) return { value: undefined, done: true };
            sent = true;
            return { value: encoder.encode(html), done: false };
          },
          cancel: async () => {},
        };
      },
    },
    text: async () => '',
  } as unknown as Response;
  const result = await verifyLandingHtml({
    origin: ORIGIN,
    paths: ['/cap'],
    fetchImpl: (async () => streamResponse) as unknown as typeof fetch,
    now: () => 1,
  });
  assert.equal(result.get('/cap')?.status, 'unavailable');
  assert.equal(result.get('/cap')?.reason, 'truncated-html');
});
