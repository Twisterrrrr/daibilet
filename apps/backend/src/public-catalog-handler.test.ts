import assert from 'node:assert/strict';
import test from 'node:test';

import { createPublicCatalogRouteHandler } from './public-catalog-handler.js';
import type { RouteContext } from './routing.js';
import type { PublicCatalogQuery } from './types/schemas.js';
import type { PublicCatalogDto } from './types/public.js';
import { supportsCatalogFilterPreviewCount } from '@daibilet/contracts/catalog';

function makeContext(route: string, query = ''): { context: RouteContext; body: string[]; headers: Array<Record<string, string>> } {
  const body: string[] = [];
  const headers: Array<Record<string, string>> = [];
  const [method, pathname] = route.split(' ', 2);
  return {
    context: {
      method,
      pathname,
      route,
      searchParams: new URLSearchParams(query),
      response: {
        writeHead: (_status: number, value: Record<string, string>) => headers.push(value),
        end: (value: string) => body.push(value),
      },
    } as unknown as RouteContext,
    body,
    headers,
  };
}

test('public catalog handler owns the route and forwards the typed query', async () => {
  const calls: unknown[] = [];
  const handler = createPublicCatalogRouteHandler({
    buildPublicCatalogCount: async () => { throw new Error("Unexpected count request"); },
    buildPublicCatalog: async (query) => {
      calls.push(query);
      return { total: 1, offset: 0, limit: 24, items: [], facets: {} } as unknown as PublicCatalogDto;
    },
  });
  const { context, body, headers } = makeContext('GET /api/public/events', 'city=moskva&limit=24&sort=price_asc');

  assert.equal(await handler(context), true);
  assert.deepEqual(calls, [{ city: 'moskva', limit: 24, sort: 'price_asc' }]);
  assert.equal(body.length, 1);
  assert.deepEqual(JSON.parse(body[0]!), { total: 1, offset: 0, limit: 24, items: [], facets: {} });
  assert.equal(headers[0]?.['cache-control'], 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
});

test('public catalog refresh invalidates canonical caches before rebuilding', async () => {
  const calls: string[] = [];
  const handler = createPublicCatalogRouteHandler({
    buildPublicCatalogCount: async () => { throw new Error("Unexpected count request"); },
    invalidatePublicCatalog: () => calls.push('invalidate'),
    buildPublicCatalog: async () => {
      calls.push('build');
      return { total: 0, offset: 0, limit: 24, items: [], facets: {} } as unknown as PublicCatalogDto;
    },
  });
  const { context, headers } = makeContext('GET /api/public/events', 'refresh=1');

  assert.equal(await handler(context), true);
  assert.deepEqual(calls, ['invalidate', 'build']);
  assert.equal(headers[0]?.['cache-control'], 'no-store');
});

test('public catalog handler leaves unrelated routes to their owner', async () => {
  let builds = 0;
  const handler = createPublicCatalogRouteHandler({
    buildPublicCatalogCount: async () => { throw new Error("Unexpected count request"); },
    buildPublicCatalog: async () => {
      builds += 1;
      return { total: 0, offset: 0, limit: 24, items: [], facets: {} } as unknown as PublicCatalogDto;
    },
  });

  assert.equal(await handler(makeContext('GET /api/public/events/example').context), false);
  assert.equal(builds, 0);
});

const countRoute = 'GET /api/public/catalog/sitemap-count/v1';
const listing = {
  generatedAt: '2026-01-01T00:00:00.000Z',
  total: 3,
  offset: 0,
  limit: 50,
  hasMore: false,
  items: [],
  facets: { cities: [], categories: [], subcategories: [], tags: [], landings: [], priceSteps: [] },
};

function setup() {
  const calls: { listing: PublicCatalogQuery[]; count: PublicCatalogQuery[] } = { listing: [], count: [] };
  const run = createPublicCatalogRouteHandler({
    buildPublicCatalog: async (query) => { calls.listing.push(query); return listing; },
    buildPublicCatalogCount: async (query) => { calls.count.push(query); return { total: 0 }; },
  });
  function request(route: string, search: string) {
    const reply: { status?: number; headers?: Record<string, string>; body?: string } = {};
    const context = {
      route,
      searchParams: new URLSearchParams(search),
      response: {
        writeHead(status: number, headers: Record<string, string>) { Object.assign(reply, { status, headers }); },
        end(body: string) { reply.body = body; },
      },
    } as unknown as RouteContext;
    return { reply, done: Promise.resolve(run(context)) };
  }
  return { calls, request };
}

test('static sitemap v1 accepts only the defined collection queries and returns scalar zero', async () => {
  const { calls, request } = setup();
  for (const q of [
    'date=weekend&sort=popular',
    'date=evening&sort=time',
    'minPrice=0&maxPrice=0&sort=popular',
    'maxPrice=2000&sort=price_asc',
    'sort=time',
  ]) {
    const { reply, done } = request(countRoute, q + '&city=kazan');
    assert.equal(await done, true);
    assert.equal(reply.status, 200);
    const headers = Object.fromEntries(Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    assert.equal(headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(reply.body ?? ''), { total: 0 });
  }
  assert.equal(calls.count.length, 5);
  assert.deepEqual(calls.count[0], { city: 'kazan', date: 'weekend', sort: 'popular' });
  assert.deepEqual(calls.listing, []);
});

test('static sitemap v1 rejects filters, refresh and unsupported intent combinations', async () => {
  const { calls, request } = setup();
  for (const q of [
    'sort=time&q=theatre',
    'sort=time&refresh=1',
    'sort=time&offset=0',
    'date=weekend&sort=time',
    'sort=price_asc&maxPrice=2001',
    'sort=time&city=not-a-sitemap-city',
    'sort=time&city=kazan&city=moscow',
  ]) {
    await assert.rejects(request(countRoute, q).done, { name: 'RequestValidationError', message: 'Request validation failed' });
  }
  assert.deepEqual(calls.count, []);
});

test('normal catalog route is unchanged; count respects version pin', async () => {
  const { calls, request } = setup();
  const { reply, done } = request('GET /api/public/events', 'sort=time&q=theatre&limit=50');
  assert.equal(await done, true);
  assert.deepEqual(JSON.parse(reply.body ?? ''), listing);
  assert.equal(calls.listing[0]?.q, 'theatre');
  assert.equal(await request(countRoute.replace('v1', 'v2'), 'sort=time').done, false);
  assert.deepEqual(calls.count, []);
});

test('filter preview uses only the scalar canonical count, preserving date and ranking inputs', async () => {
  const counts: Array<{ query: PublicCatalogQuery; options?: { narrowDateCandidates?: boolean } }> = [];
  const handler = createPublicCatalogRouteHandler({
    buildPublicCatalog: async () => { throw new Error('Preview must not request listing or facets'); },
    invalidatePublicCatalog: () => { throw new Error('Preview must not refresh R2'); },
    buildPublicCatalogCount: async (query, options) => { counts.push({query, ...(options ? { options } : {})}); return {total: 42}; },
  });
  const url = 'limit=1&city=moskva&category=concerts&q=organ&from=2026-12-24&to=2027-01-07&sort=price_asc&minPrice=600&maxPrice=4000&ageMax=12&excludeLanding=new-year&filterCount=1';
  const { context, body, headers } = makeContext('GET /api/public/events', url);
  assert.equal(await handler(context), true);
  assert.deepEqual(JSON.parse(body[0]!), {total:42});
  assert.equal(headers[0]?.['cache-control'], 'no-store');
  assert.deepEqual(counts, [{
    query: {limit:1, city:'moskva', category:'concerts', q:'organ', from:'2026-12-24', to:'2027-01-07',
      sort:'price_asc', minPrice:600, maxPrice:4000, ageMax:12, excludeLanding:['new-year']},
    options: { narrowDateCandidates:true },
  }]);
});

test('unsupported browser drafts stay on the legacy listing without a preview selector', async () => {
  const { calls, request } = setup();
  const cases = [
    'limit=1&ids=kept', 'limit=1&refresh=1', 'limit=7', 'limit=1&city=a&city=b',
    'limit=1&city=moskva&from=2026-12-24',
    'limit=1&from=2026-12-24&to=2027-01-07',
    'limit=1&city=moskva&from=2026-12-24&to=2028-01-07',
    'limit=1&city=moskva&from=2026-02-30&to=2026-04-01',
    'limit=1&city=moskva&from=2027-01-07&to=2026-12-24',
    'limit=1&city=moskva&from=2026-12-24&to=2027-01-07&date=weekend',
    'limit=1&unknown=yes',
  ];
  for (const qs of cases) {
    assert.equal(supportsCatalogFilterPreviewCount(new URLSearchParams(qs)), false, qs);
    await assert.rejects(request('GET /api/public/events', qs+'&filterCount=1').done, {name: 'RequestValidationError'});
  }
  for (const opts of ['&filterCount=2', '&filterCount=1&filterCount=1']) {
    await assert.rejects(request('GET /api/public/events', 'limit=1&city=moskva'+opts).done, {name:'RequestValidationError'});
  }
  assert.equal(supportsCatalogFilterPreviewCount(new URLSearchParams('limit=1&city=moskva&sort=popular&date=weekend')), true);
  assert.equal(supportsCatalogFilterPreviewCount(new URLSearchParams('limit=1&ageMax=12&maxPrice=3000')), true);
  assert.equal(await request('GET /api/public/events', 'limit=1&city=moskva&from=2026-12-24').done, true);
  assert.equal(calls.listing.length, 1);
  assert.equal(calls.count.length, 0);
});
