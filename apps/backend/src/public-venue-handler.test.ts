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
        setHeader: () => {},
        writeHead: (_status: number, value: Record<string, string>) => headers.push(value),
        end: (value: string) => body.push(value),
      },
    } as unknown as RouteContext,
    body,
    headers,
  };
}

test('venue collection and detail are owned by typed builders', async () => {
  const calls: Array<{ query: string; refresh: boolean | undefined }> = [];
  const handler = createPublicVenueRouteHandler({
    buildVenues: async (query, refresh) => {
      calls.push({ query: query.toString(), refresh });
      return { items: [] } as unknown as PublicVenuesDto;
    },
    buildVenue: async () => null,
    buildVenueMapTip: async () => null,
  });
  const { context, body, headers } = makeContext('GET', '/api/public/venues', 'city=moskva&limit=24&counts=0');

  assert.equal(await handler(context), true);
  assert.deepEqual(calls, [{ query: 'city=moskva&limit=24&counts=0', refresh: false }]);
  assert.deepEqual(JSON.parse(body[0]!), { items: [] });
  assert.equal(headers[0]?.['cache-control'], 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
  assert.equal(await handler(makeContext('GET', '/api/public/venues/example').context), true);
});

test('venue collection refresh invalidates public caches and forces a fresh build', async () => {
  const calls: string[] = [];
  const handler = createPublicVenueRouteHandler({
    invalidatePublicVenues: () => calls.push('invalidate'),
    buildVenues: async (_query, refresh) => {
      calls.push(`build:${refresh}`);
      return { items: [] } as unknown as PublicVenuesDto;
    },
    buildVenue: async () => null,
    buildVenueMapTip: async () => null,
  });

  assert.equal(await handler(makeContext('GET', '/api/public/venues', 'refresh=1&family=location').context), true);
  assert.deepEqual(calls, ['invalidate', 'build:true']);
});

test('venue collection handler leaves non-GET requests to the legacy owner', async () => {
  let builds = 0;
  const handler = createPublicVenueRouteHandler({
    buildVenues: async () => {
      builds += 1;
      return { items: [] } as unknown as PublicVenuesDto;
    },
    buildVenue: async () => null,
    buildVenueMapTip: async () => null,
  });

  assert.equal(await handler(makeContext('POST', '/api/public/venues').context), false);
  assert.equal(builds, 0);
});

test('venue detail returns 404 from typed builder when the venue is unavailable', async () => {
  const handler = createPublicVenueRouteHandler({
    buildVenues: async () => ({ items: [] } as unknown as PublicVenuesDto),
    buildVenue: async () => null,
    buildVenueMapTip: async () => null,
  });
  const { context, body, headers } = makeContext('GET', '/api/public/venues/missing');

  assert.equal(await handler(context), true);
  assert.deepEqual(JSON.parse(body[0]!), { error: 'not_found' });
  assert.equal(headers[0]?.['cache-control'], 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
});

test('venue event-counts and map-tip are owned by typed handlers', async () => {
  const handler = createPublicVenueRouteHandler({
    buildVenues: async () => ({ items: [] } as unknown as PublicVenuesDto),
    buildVenue: async () => null,
    buildVenueEventCounts: async (ids) => ({ generatedAt: 'now', counts: Object.fromEntries(ids.map((id) => [id, 1])) }),
    buildVenueMapTip: async () => null,
  });
  const counts = makeContext('GET', '/api/public/venues/event-counts', 'ids=a,b');

  assert.equal(await handler(counts.context), true);
  assert.deepEqual(JSON.parse(counts.body[0]!), { generatedAt: 'now', counts: { a: 1, b: 1 } });
  assert.equal(await handler(makeContext('GET', '/api/public/venues/map-tip', 'id=missing').context), true);
});

test('Places namespace is exact compatibility alias, including 404 and scoped query', async () => {
  const calls:string[]=[];
  const handler=createPublicVenueRouteHandler({
    buildVenues: async q=>{ calls.push(q.toString()); return {items:[]} as unknown as PublicVenuesDto; },
    buildVenue: async id=>{calls.push(id);return null;},
    buildVenueMapTip:async()=>null,
  });
  for (const suffix of ['', '/missing']) {
    const query=suffix?'':'city=moskva&limit=24&counts=0';
    const a=makeContext('GET','/api/public/venues'+suffix,query);
    const b=makeContext('GET','/api/public/places'+suffix,query);
    assert.equal(await handler(a.context),true);
    assert.equal(await handler(b.context),true);
    assert.deepEqual(b.body,a.body);
    assert.deepEqual(b.headers,a.headers);
  }
  assert.deepEqual(calls,['city=moskva&limit=24&counts=0','city=moskva&limit=24&counts=0','missing','missing']);
  assert.equal(await handler(makeContext('GET','/api/public/places-extra').context),false);
});

test('CityFirst typed Places reads the exact admitted facet and preserves native pagination', async () => {
  const calls: string[] = [];
  const row = { id: 'p1', name: 'Fixture museum', slug: 'fixture-museum' };
  const handler = createPublicVenueRouteHandler({
    buildVenues: async () => { calls.push('legacy'); return { venues: [] } as unknown as PublicVenuesDto; },
    buildVenue: async () => null,
    buildVenueMapTip: async () => null,
    readCommittedPlaces: (city, type) => {
      calls.push(city + ':' + type);
      return { status: 'ready', epoch: '12', slice: { generatedAt: 'now', total: 1, countsPending: false,
        stats: { venues: 1, cities: {}, types: {} }, cards: [{row}] } } as unknown as ReturnType<NonNullable<Parameters<typeof createPublicVenueRouteHandler>[0]['readCommittedPlaces']>>;
    },
  });
  const exact = makeContext('GET', '/api/public/places', 'city=moscow&limit=24&counts=0&type=museum%2Cart_space%2Cmuseum_art_space&subtype=museum%2Cgallery');
  assert.equal(await handler(exact.context), true);
  assert.deepEqual(calls, ['moscow:museums']);
  assert.equal(JSON.parse(exact.body[0]!).total, 1);
  assert.equal(JSON.parse(exact.body[0]!).venues[0].id, 'p1');
  const other = makeContext('GET', '/api/public/places', 'city=moscow&limit=24&counts=0&type=unregistered');
  assert.equal(await handler(other.context), true);
  assert.deepEqual(calls, ['moscow:museums','legacy']);
});
