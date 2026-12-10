import assert from 'node:assert/strict';
import test from 'node:test';

import { createPublicCatalogRouteHandler } from './public-catalog-handler.js';
import type { RouteContext } from './routing.js';
import type { PublicCatalogQuery } from './types/schemas.js';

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

function setup(enabled = true) {
  const calls: { listing: PublicCatalogQuery[]; count: PublicCatalogQuery[] } = { listing: [], count: [] };
  const run = createPublicCatalogRouteHandler({
    enabled,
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

test('normal catalog route is unchanged; count respects typed API flag and version pin', async () => {
  const { calls, request } = setup();
  const { reply, done } = request('GET /api/public/events', 'sort=time&q=theatre&limit=50');
  assert.equal(await done, true);
  assert.deepEqual(JSON.parse(reply.body ?? ''), listing);
  assert.equal(calls.listing[0]?.q, 'theatre');
  assert.equal(await request(countRoute.replace('v1', 'v2'), 'sort=time').done, false);
  assert.equal(await setup(false).request(countRoute, 'sort=time').done, false);
  assert.deepEqual(calls.count, []);
});
