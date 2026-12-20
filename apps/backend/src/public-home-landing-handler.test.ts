import assert from 'node:assert/strict';
import test from 'node:test';

import { createPublicHomeLandingRouteHandler } from './public-home-landing-handler.js';
import type { RouteContext } from './routing.js';

function makeContext(method: string, pathname: string, query = '') {
  const body: string[] = [];
  const headers: Array<Record<string, string>> = [];
  const context = {
    method,
    pathname,
    route: `${method} ${pathname}`,
    searchParams: new URLSearchParams(query),
    response: {
      writeHead: (_status: number, value: Record<string, string>) => headers.push(value),
      end: (value: string) => body.push(value),
    },
  } as unknown as RouteContext;
  return { context, body, headers };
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
