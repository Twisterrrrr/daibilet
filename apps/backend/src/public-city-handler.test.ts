import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createPublicCityRouteHandler } from './public-city-handler.js';

function makeContext(pathname: string, search = '', method = 'GET') {
  const url = new URL(`http://localhost${pathname}${search}`);
  const result: { statusCode?: number; headers?: Record<string, string>; body?: string } = {};
  const response = {
    writeHead(statusCode: number, headers: Record<string, string>) {
      result.statusCode = statusCode;
      result.headers = headers;
    },
    end(body: string) {
      result.body = body;
    },
  };
  return {
    context: {
      request: {} as never,
      response: response as never,
      url,
      pathname: url.pathname,
      method,
      route: `${method} ${url.pathname}`,
      searchParams: url.searchParams,
    },
    result,
  };
}

test('public destinations always use the typed builder and forward refresh', async () => {
  const calls: boolean[] = [];
  const handler = createPublicCityRouteHandler({
    buildDestinations: async (refresh) => {
      calls.push(Boolean(refresh));
      return { generatedAt: 'now', destinations: [] };
    },
    buildCity: async () => null,
  });
  const { context, result } = makeContext('/api/public/destinations', '?refresh=1');

  assert.equal(await handler(context as never), true);
  assert.deepEqual(calls, [true]);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body || '{}'), { generatedAt: 'now', destinations: [] });
});

test('public city pages decode the route slug and preserve typed not-found semantics', async () => {
  const calls: Array<[string, boolean]> = [];
  const handler = createPublicCityRouteHandler({
    buildDestinations: async () => ({ generatedAt: 'now', destinations: [] }),
    buildCity: async (slug, refresh) => {
      calls.push([slug, Boolean(refresh)]);
      return null;
    },
  });
  const { context, result } = makeContext('/api/public/cities/saint%20petersburg', '?refresh=1');

  assert.equal(await handler(context as never), true);
  assert.deepEqual(calls, [['saint petersburg', true]]);
  assert.equal(result.statusCode, 404);
  assert.deepEqual(JSON.parse(result.body || '{}'), { error: 'not_found' });
});

test('public city success keeps the JSON HTTP contract and forwards refresh', async () => {
  const calls: Array<[string, boolean]> = [];
  const payload = {
    generatedAt: 'now',
    city: { id: 'city-1', slug: 'moskva', name: 'Москва' },
    sessions: [],
    venues: [],
    landings: [],
    stats: { events: 0, venues: 0, categories: 0, priceFrom: null },
  };
  const handler = createPublicCityRouteHandler({
    buildDestinations: async () => ({ generatedAt: 'now', destinations: [] }),
    buildCity: async (slug, refresh) => {
      calls.push([slug, Boolean(refresh)]);
      return payload as never;
    },
  });
  const { context, result } = makeContext('/api/public/cities/moskva', '?refresh=1');

  assert.equal(await handler(context as never), true);
  assert.deepEqual(calls, [['moskva', true]]);
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers?.['content-type'], 'application/json; charset=utf-8');
  assert.deepEqual(JSON.parse(result.body || '{}'), payload);
});

test('non-GET city requests and unrelated paths pass through', async () => {
  const handler = createPublicCityRouteHandler({
    buildDestinations: async () => ({ generatedAt: 'now', destinations: [] }),
    buildCity: async () => null,
  });
  const post = makeContext('/api/public/destinations', '', 'POST');
  const unrelated = makeContext('/api/public/cities');

  assert.equal(await handler(post.context as never), false);
  assert.equal(await handler(unrelated.context as never), false);
});

test('production entrypoint owns city routes without legacy API cache builders', () => {
  const server = readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  const legacyDto = readFileSync(new URL('./dto.js', import.meta.url), 'utf8');
  const entrypoint = readFileSync(new URL('./server-entry.ts', import.meta.url), 'utf8');
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

  assert.equal(manifest.scripts.dev, 'tsx src/server-entry.ts');
  assert.equal(manifest.scripts.start, 'tsx src/server-entry.ts');
  assert.match(entrypoint, /createPublicCityRouteHandler\(\{[\s\S]*?buildDestinations: buildPublicDestinationsDto/);
  assert.doesNotMatch(server, /GET \/api\/public\/destinations/);
  assert.doesNotMatch(server, /publicCityMatch/);
  assert.match(server, /buildPublicCityPage: publicCitySocialPreviewBuilder/);
  assert.match(entrypoint, /registerPublicCitySocialPreviewBuilder\(\(_db: unknown, slug: string\) => buildPublicCityDto\(slug\)\)/);
  assert.doesNotMatch(legacyDto, /publicDestinationsCache/);
});

test('cold prepared hub sends no-store 503, while a true miss is still 404', async () => {
  const { CitySnapshotUnavailable } = await import('./public-city-readiness.js');
  let phase = 'cold';
  const handler = createPublicCityRouteHandler({
    buildDestinations: async () => { throw new Error('city requests must not call global destinations'); },
    buildCity: async () => {
      if (phase === 'cold') throw new CitySnapshotUnavailable();
      if (phase === 'broken') throw new Error('unexpected');
      return null;
    },
  });
  const cold = makeContext('/api/public/cities/moskva');
  assert.equal(await handler(cold.context as never), true);
  assert.equal(cold.result.statusCode, 503);
  assert.equal(cold.result.headers?.['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(cold.result.body!), { error: 'city_snapshot_unavailable' });
  phase = 'ready';
  const unknown = makeContext('/api/public/cities/no-such-city');
  await handler(unknown.context as never);
  assert.equal(unknown.result.statusCode, 404);
  phase = 'broken';
  await assert.rejects(async () => handler(cold.context as never), /unexpected/);
});
