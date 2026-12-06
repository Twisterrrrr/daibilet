import assert from 'node:assert/strict';
import test from 'node:test';

import { createPublicVenueRouteHandler } from './public-venue-handler.js';
import type { RouteContext } from './routing.js';
import type { PublicVenuesDto } from './types/public.js';

function makeContext(method: string, pathname: string, query = ''): { context: RouteContext; body: string[]; headers: Array<Record<string, string>> } {
  const body: string[] = [];
  const headers: Array<Record<string, string>> = [];
  const route = `${method} ${pathname}`;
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

test('venue collection is owned by typed builder even while other venue routes are gated', async () => {
  const calls: Array<{ query: string; refresh: boolean | undefined }> = [];
  const handler = createPublicVenueRouteHandler({
    enabled: false,
    buildVenues: async (query, refresh) => {
      calls.push({ query: query.toString(), refresh });
      return { items: [] } as unknown as PublicVenuesDto;
    },
    buildVenue: async () => null,
  });
  const { context, body, headers } = makeContext('GET', '/api/public/venues', 'city=moskva&limit=24&counts=0');

  assert.equal(await handler(context), true);
  assert.deepEqual(calls, [{ query: 'city=moskva&limit=24&counts=0', refresh: false }]);
  assert.deepEqual(JSON.parse(body[0]!), { items: [] });
  assert.equal(headers[0]?.['cache-control'], 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
  assert.equal(await handler(makeContext('GET', '/api/public/venues/example').context), false);
});

test('venue collection refresh invalidates public caches and forces a fresh build', async () => {
  const calls: string[] = [];
  const handler = createPublicVenueRouteHandler({
    enabled: false,
    invalidatePublicVenues: () => calls.push('invalidate'),
    buildVenues: async (_query, refresh) => {
      calls.push(`build:${refresh}`);
      return { items: [] } as unknown as PublicVenuesDto;
    },
    buildVenue: async () => null,
  });

  assert.equal(await handler(makeContext('GET', '/api/public/venues', 'refresh=1&family=location').context), true);
  assert.deepEqual(calls, ['invalidate', 'build:true']);
});

test('venue collection handler leaves non-GET requests to the legacy owner', async () => {
  let builds = 0;
  const handler = createPublicVenueRouteHandler({
    enabled: true,
    buildVenues: async () => {
      builds += 1;
      return { items: [] } as unknown as PublicVenuesDto;
    },
    buildVenue: async () => null,
  });

  assert.equal(await handler(makeContext('POST', '/api/public/venues').context), false);
  assert.equal(builds, 0);
});
