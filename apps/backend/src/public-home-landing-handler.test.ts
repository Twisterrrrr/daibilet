import { LANDING_PAGE_SESSION_LIMIT, selectLandingScheduleSessions } from './public-landing-page-sessions.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import { createPublicHomeLandingRouteHandler } from './public-home-landing-handler.js';
import type { RouteContext } from './routing.js';

function makeContext(method: string, pathname: string, query = '') {
  const body: string[] = [];
  const statusCodes: number[] = [];
  const headers: Array<Record<string, string>> = [];
  const context = {
    method,
    pathname,
    route: `${method} ${pathname}`,
    searchParams: new URLSearchParams(query),
    response: {
      writeHead: (status: number, value: Record<string, string>) => { statusCodes.push(status); headers.push(value); },
      end: (value: string) => body.push(value),
    },
  } as unknown as RouteContext;
  return { context, body, headers, statusCodes };
}

test('home refresh invalidates public caches and preserves the public JSON contract', async () => {
  const calls: string[] = [];
  const handler = createPublicHomeLandingRouteHandler({
    buildHome: async (refresh) => { calls.push(`home:${refresh}`); return { sessions: [] }; },
    buildHomePreview: async () => ({}),
    buildLanding: async () => null,
    buildLandingsCatalog: async () => ({}),
    invalidateCaches: (reason) => calls.push(`invalidate:${reason}`),
  });
  const { context, body, headers } = makeContext('GET', '/api/public/home', 'refresh=1');

  assert.equal(await handler(context), true);
  assert.deepEqual(calls, ['invalidate:public home refresh', 'home:true']);
  assert.deepEqual(JSON.parse(body[0]!), { sessions: [] });
  assert.equal(headers[0]?.['cache-control'], 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
});

test('landing preserves decoded slug, normalized city and legacy null payload', async () => {
  const calls: unknown[][] = [];
  const handler = createPublicHomeLandingRouteHandler({
    buildHome: async () => ({}),
    buildHomePreview: async () => ({}),
    buildLanding: async (...args) => { calls.push(args); return null; },
    buildLandingsCatalog: async () => ({}),
    invalidateCaches: () => undefined,
  });
  const { context, body, headers } = makeContext('GET', '/api/public/landings/%D0%BC%D0%BE%D1%81%D0%BA%D0%B2%D0%B0', 'city= MOSKVA ');

  assert.equal(await handler(context), true);
  assert.deepEqual(calls, [['москва', false, 'moskva']]);
  assert.equal(body[0], 'null');
  assert.equal(headers[0]?.['cache-control'], 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
});

test('handler leaves unrelated methods and routes to the next owner', async () => {
  const handler = createPublicHomeLandingRouteHandler({
    buildHome: async () => ({}),
    buildHomePreview: async () => ({}),
    buildLanding: async () => null,
    buildLandingsCatalog: async () => ({}),
    invalidateCaches: () => undefined,
  });
  assert.equal(await handler(makeContext('POST', '/api/public/home').context), false);
  assert.equal(await handler(makeContext('GET', '/api/public/home/other').context), false);
});

test('landing calendar routes valid dates uncached and rejects invalid dates before building', async () => {
  const calls: unknown[][] = [];
  const handler = createPublicHomeLandingRouteHandler({
    buildHome: async () => null,
    buildHomePreview: async () => null,
    buildLandingsCatalog: async () => null,
    invalidateCaches: () => undefined,
    buildLanding: async (...args) => {
      calls.push(args);
      return args[0] === 'missing' ? null : { sessions: [] };
    },
  });
  for (const [slug, query, status] of [
    ['concerts', 'city=Kazan&on=2028-02-29', 200],
    ['concerts', 'on=2027-02-29', 400],
    ['concerts', 'on=2028-02-29&on=2028-03-01', 400],
    ['missing', 'on=2028-02-29', 404],
  ] as const) {
    const { context, body, headers, statusCodes } = makeContext('GET', '/api/public/landings/' + slug, query);
    assert.equal(await handler(context), true);
    assert.equal(statusCodes[0], status);
    assert.equal(headers[0]?.['cache-control'], 'no-store');
    if (status === 200) assert.deepEqual(JSON.parse(body[0]!), { sessions: [], scheduleDay: '2028-02-29' });
  }
  assert.deepEqual(calls, [['concerts', false, 'kazan', '2028-02-29'], ['missing', false, '', '2028-02-29']]);
});

test('dated landing HTTP returns all 61 ordered matches while undated SSR keeps 48', async () => {
  const rows = Array.from({ length: 61 }, (_, i) => ({ id: 'event-' + i, citySlug: 'kazan' }));
  const handler = createPublicHomeLandingRouteHandler({
    buildHome: async () => null,
    buildHomePreview: async () => null,
    buildLandingsCatalog: async () => null,
    invalidateCaches: () => undefined,
    buildLanding: async (_slug, _refresh, _city, day) => {
      const { pageSessions, matchCount } = selectLandingScheduleSessions(rows, day);
      return { sessions: pageSessions, total: matchCount };
    },
  });
  for (const [search, limit] of [
    ['city=kazan&on=2028-02-29', rows.length],
    ['city=kazan', LANDING_PAGE_SESSION_LIMIT],
  ] as const) {
    const { context, body, headers, statusCodes } = makeContext('GET', '/api/public/landings/concerts', search);
    assert.equal(await handler(context), true);
    assert.equal(statusCodes[0], 200);
    const response = JSON.parse(body[0]!);
    assert.equal(response.total, rows.length);
    assert.deepEqual(response.sessions, rows.slice(0, limit));
    if (search.includes('on=')) assert.equal(headers[0]?.['cache-control'], 'no-store');
  }
});
