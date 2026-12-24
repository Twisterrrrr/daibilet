import assert from 'node:assert/strict';
import test from 'node:test';

import { createPublicEventRouteHandler } from './public-event-handler.js';
import { createPublicEventDtoCache } from './public-event-dto-cache.js';
import {
  PublicEventBuildUnavailableError,
  PublicEventRequestAbortedError,
} from './public-event-build-errors.js';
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

test('schedule-v1 receives the request AbortSignal and abort writes no response', async () => {
  const closeListeners: Array<() => void> = [];
  let receivedSignal: AbortSignal | undefined;
  let ended = false;
  const handler = createPublicEventRouteHandler({
    buildPublicEvent: async () => { throw new Error('unexpected full builder'); },
    buildPublicEventSchedule: async (_slug, _pagination, options) => {
      receivedSignal = options?.signal;
      return await new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new PublicEventRequestAbortedError()), { once: true });
      });
    },
  });
  const context = {
    method: 'GET',
    pathname: '/api/public/events/example',
    searchParams: new URLSearchParams('view=schedule-v1'),
    response: {
      writableEnded: false,
      on: (event: string, listener: () => void) => {
        if (event === 'close') closeListeners.push(listener);
      },
      off: () => undefined,
      writeHead: () => { throw new Error('must not write after abort'); },
      end: () => { ended = true; },
    },
  } as unknown as RouteContext;

  const pending = handler(context);
  assert.ok(receivedSignal instanceof AbortSignal);
  assert.equal(receivedSignal?.aborted, false);
  assert.equal(closeListeners.length, 1);
  for (const listener of closeListeners) listener();
  assert.equal(receivedSignal?.aborted, true);
  assert.equal(await pending, true);
  assert.equal(ended, false);
});

test('overload and build timeout map to 503 with Retry-After and no-store', async () => {
  for (const code of ['event_build_overloaded', 'event_build_timeout'] as const) {
    const handler = createPublicEventRouteHandler({
      buildPublicEvent: async () => { throw new PublicEventBuildUnavailableError(code, { retryAfterSeconds: 2 }); },
    });
    let status: number | undefined;
    let headers: Record<string, string> = {};
    let body = '';
    const context = {
      method: 'GET',
      pathname: '/api/public/events/overloaded',
      searchParams: new URLSearchParams(),
      response: {
        writeHead: (value: number, responseHeaders: Record<string, string>) => {
          status = value;
          headers = responseHeaders;
        },
        end: (value: string) => { body = value; },
      },
    } as unknown as RouteContext;
    assert.equal(await handler(context), true);
    assert.equal(status, 503);
    assert.equal(headers['retry-after'], '2');
    assert.equal(headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(body), { error: code });
  }
});

test('transient store failures map to 503 while unexpected errors stay 500-class', async () => {
  const transient = Object.assign(new Error("Can't reach database server at 127.0.0.1:55432"), { code: 'P2010' });
  const transientHandler = createPublicEventRouteHandler({
    buildPublicEvent: async () => { throw transient; },
  });
  let status: number | undefined;
  let headers: Record<string, string> = {};
  let body = '';
  const context = {
    method: 'GET',
    pathname: '/api/public/events/db-down',
    searchParams: new URLSearchParams(),
    response: {
      writeHead: (value: number, responseHeaders: Record<string, string>) => {
        status = value;
        headers = responseHeaders;
      },
      end: (value: string) => { body = value; },
    },
  } as unknown as RouteContext;
  assert.equal(await transientHandler(context), true);
  assert.equal(status, 503);
  assert.equal(headers['retry-after'], '1');
  assert.equal(headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(body), { error: 'event_store_unavailable' });

  const bugHandler = createPublicEventRouteHandler({
    buildPublicEvent: async () => { throw new Error('unexpected programming error'); },
  });
  await assert.rejects(async () => { await bugHandler(context); }, /unexpected programming error/);
});

test('client disconnect aborts waiting and writes no response', async () => {
  const listeners = new Map<string, () => void>();
  let status: number | undefined;
  let wrote = false;
  let receivedSignal: AbortSignal | undefined;
  let rejectBuild!: (error: unknown) => void;
  const buildPromise = new Promise<never>((_resolve, reject) => { rejectBuild = reject; });
  const handler = createPublicEventRouteHandler({
    buildPublicEvent: (_slug, _refresh, _pagination, options) => {
      receivedSignal = options?.signal;
      options?.signal?.addEventListener('abort', () => rejectBuild(new PublicEventRequestAbortedError()));
      return buildPromise;
    },
  });
  const response = {
    writableEnded: false,
    on: (event: string, listener: () => void) => { listeners.set(event, listener); },
    off: (event: string) => { listeners.delete(event); },
    writeHead: () => { wrote = true; status = 503; },
    end: () => { wrote = true; },
  };
  const context = {
    method: 'GET',
    pathname: '/api/public/events/aborted',
    searchParams: new URLSearchParams(),
    response,
    request: { once: () => undefined, off: () => undefined },
  } as unknown as RouteContext;

  const pending = handler(context);
  assert.ok(receivedSignal, 'request abort signal must be forwarded');
  assert.equal(receivedSignal!.aborted, false);
  listeners.get('close')?.();
  assert.equal(receivedSignal!.aborted, true);
  assert.equal(await pending, true);
  assert.equal(wrote, false);
  assert.equal(status, undefined);
});
