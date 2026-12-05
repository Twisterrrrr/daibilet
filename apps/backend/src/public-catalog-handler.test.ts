import assert from 'node:assert/strict';
import test from 'node:test';

import { createPublicCatalogRouteHandler } from './public-catalog-handler.js';
import type { RouteContext } from './routing.js';
import type { PublicCatalogDto } from './types/public.js';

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

test('uses injected city reader only for scoped non-refresh requests and falls back when unavailable', async () => {
  const calls: string[] = [];
  const handler = createPublicCatalogRouteHandler({
    buildCityPublicCatalog: async () => { calls.push('city'); return null; },
    buildPublicCatalog: async () => {
      calls.push('typed');
      return { total: 0, offset: 0, limit: 24, items: [], facets: {} } as unknown as PublicCatalogDto;
    },
  });
  await handler(makeContext('GET /api/public/events', 'city=moskva').context);
  await handler(makeContext('GET /api/public/events', 'city=moskva&refresh=1').context);
  await handler(makeContext('GET /api/public/events', 'city=all').context);
  assert.deepEqual(calls, ['city', 'typed', 'typed', 'typed']);
});

test('public catalog handler leaves unrelated routes to their owner', async () => {
  let builds = 0;
  const handler = createPublicCatalogRouteHandler({
    buildPublicCatalog: async () => {
      builds += 1;
      return { total: 0, offset: 0, limit: 24, items: [], facets: {} } as unknown as PublicCatalogDto;
    },
  });

  assert.equal(await handler(makeContext('GET /api/public/events/example').context), false);
  assert.equal(builds, 0);
});
