import assert from 'node:assert/strict';
import test from 'node:test';

import { createPublicEventRouteHandler } from './public-event-handler.js';
import { createPublicEventDtoCache } from './public-event-dto-cache.js';
import type { PublicEventPageDto } from './types/public.js';
import type { RouteContext } from './routing.js';

test('event detail handler leaves freshness endpoint to the collection router', async () => {
  let detailCalls = 0;
  const handler = createPublicEventRouteHandler({
    buildPublicEvent: async () => {
      detailCalls += 1;
      return null;
    },
  });
  const context = {
    method: 'GET',
    pathname: '/api/public/events/freshness',
    searchParams: new URLSearchParams(),
  } as RouteContext;

  assert.equal(await handler(context), false);
  assert.equal(detailCalls, 0);
});

test('event detail handler forwards offset and limit to the event builder', async () => {
  let received: unknown[] = [];
  const handler = createPublicEventRouteHandler({
    buildPublicEvent: async (...args) => {
      received = args;
      return { sessions: [], offers: [], related: [], landings: [], stats: { sessions: 0, priceFrom: null, vacant: null } } as unknown as PublicEventPageDto;
    },
  });
  const responseBody: string[] = [];
  const context = {
    method: 'GET',
    pathname: '/api/public/events/example',
    searchParams: new URLSearchParams('refresh=1&sessionsOffset=64&sessionsLimit=32'),
    response: {
      writeHead: () => undefined,
      end: (body: string) => { responseBody.push(body); },
    },
  } as unknown as RouteContext;

  assert.equal(await handler(context), true);
  assert.deepEqual(received, ['example', true, { sessionsOffset: 64, sessionsLimit: 32 }]);
  assert.equal(responseBody.length, 1);
});

test('event detail handler defaults invalid pagination to the first public page', async () => {
  let received: unknown[] = [];
  const handler = createPublicEventRouteHandler({
    buildPublicEvent: async (...args) => {
      received = args;
      return null;
    },
  });
  const context = {
    method: 'GET',
    pathname: '/api/public/events/example',
    searchParams: new URLSearchParams('sessionsOffset=-1&sessionsLimit=invalid'),
    response: { writeHead: () => undefined, end: () => undefined },
  } as unknown as RouteContext;

  assert.equal(await handler(context), true);
  assert.deepEqual(received, ['example', false, { sessionsOffset: 0, sessionsLimit: 32 }]);
});

test('event detail handler returns 404 JSON for a missing event', async () => {
  let statusCode: number | undefined;
  let body = '';
  const handler = createPublicEventRouteHandler({ buildPublicEvent: async () => null });
  const context = {
    method: 'GET',
    pathname: '/api/public/events/missing',
    searchParams: new URLSearchParams(),
    response: {
      writeHead: (status: number) => { statusCode = status; },
      end: (value: string) => { body = value; },
    },
  } as unknown as RouteContext;

  assert.equal(await handler(context), true);
  assert.equal(statusCode, 404);
  assert.deepEqual(JSON.parse(body), { error: 'not_found' });
});

test('an event published after a 404 is immediately visible and only the success is cacheable', async () => {
  const cache = createPublicEventDtoCache<PublicEventPageDto | null>(() => 120_000);
  const publishedDto = { event: { slug: 'publish-after-miss' } } as PublicEventPageDto;
  let published = false;
  let loads = 0;
  const handler = createPublicEventRouteHandler({
    buildPublicEvent: (slug, refresh) => cache.read(slug, async () => {
      loads += 1;
      return published ? publishedDto : null;
    }, refresh),
  });
  async function get() {
    let status: number | undefined;
    let cacheControl = '';
    let body = '';
    const context = {
      method: 'GET',
      pathname: '/api/public/events/publish-after-miss',
      searchParams: new URLSearchParams(),
      response: {
        writeHead: (value: number, headers: Record<string, string>) => {
          status = value;
          cacheControl = headers['cache-control'] ?? '';
        },
        end: (value: string) => { body = value; },
      },
    } as unknown as RouteContext;
    assert.equal(await handler(context), true);
    return { status, cacheControl, body: JSON.parse(body) };
  }
  assert.deepEqual(await get(), { status: 404, cacheControl: 'no-store', body: { error: 'not_found' } });
  published = true;
  const first = await get();
  assert.equal(first.status, 200);
  assert.notEqual(first.cacheControl, 'no-store');
  assert.deepEqual(first.body, publishedDto);
  assert.deepEqual(await get(), first);
  assert.equal(loads, 2);
});

test('schedule-v1 is opt-in and does not invoke the full EventPage builder', async () => {
  let received: unknown[] = [];
  let cacheControl = '';
  const body: string[] = [];
  const handler = createPublicEventRouteHandler({
    buildPublicEvent: async () => { throw new Error('unexpected full builder'); },
    buildPublicEventSchedule: async (...args) => {
      received = args;
      return { scheduleVersion: 'v1', sessions: [], sessionsOffset: 716, sessionsNextOffset: 716,
        sessionsHasMore: false, sessionsTotal: 716 };
    },
  });
  const context = {
    method: 'GET', pathname: '/api/public/events/example',
    searchParams: new URLSearchParams('view=schedule-v1&sessionsOffset=716&sessionsLimit=10000'),
    response: { writeHead: (_status: number, headers: Record<string, string>) => { cacheControl = headers['cache-control'] || ''; }, end: (value: string) => { body.push(value); } },
  } as unknown as RouteContext;
  assert.equal(await handler(context), true);
  assert.equal(cacheControl, 'no-store');
  assert.deepEqual(received, ['example', { sessionsOffset: 716, sessionsLimit: 32 }]);
  assert.deepEqual(Object.keys(JSON.parse(body[0]!)).sort(),
    ['scheduleVersion', 'sessions', 'sessionsOffset', 'sessionsNextOffset', 'sessionsHasMore', 'sessionsTotal'].sort());
});
