import assert from 'node:assert/strict';
import test from 'node:test';

import { createPublicSearchRouteHandler } from './public-search-handler.js';
import type { RouteContext } from './routing.js';

function makeContext(method: string, pathname: string, query = ''): {
  context: RouteContext;
  body: string[];
  headers: Array<Record<string, string>>;
} {
  const body: string[] = [];
  const headers: Array<Record<string, string>> = [];
  return {
    context: {
      method,
      pathname,
      route: `${method} ${pathname}`,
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

test('header search is owned by typed builder with query parameters preserved', async () => {
  const calls: string[] = [];
  const handler = createPublicSearchRouteHandler({
    buildSearch: async (params) => {
      calls.push(params.toString());
      return { generatedAt: 'now', query: 'москва', items: [] };
    },
    buildResults: async () => ({ generatedAt: 'now', query: '', city: null, type: 'all', page: 1, pageSize: 16, sections: {} }),
  });
  const { context, body, headers } = makeContext('GET', '/api/public/search', 'q=%D0%BC%D0%BE%D1%81%D0%BA%D0%B2%D0%B0&city=moskva');

  assert.equal(await handler(context), true);
  assert.deepEqual(calls, ['q=%D0%BC%D0%BE%D1%81%D0%BA%D0%B2%D0%B0&city=moskva']);
  assert.deepEqual(JSON.parse(body[0]!), { generatedAt: 'now', query: 'москва', items: [] });
  assert.equal(headers[0]?.['cache-control'], 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
});

test('full search results route is owned by typed builder', async () => {
  const calls: string[] = [];
  const handler = createPublicSearchRouteHandler({
    buildSearch: async () => ({ generatedAt: 'now', query: '', items: [] }),
    buildResults: async (params) => {
      calls.push(params.toString());
      return { generatedAt: 'now', query: 'музей', city: 'moskva', type: 'venues', page: 2, pageSize: 16, sections: {} };
    },
  });
  const { context, body } = makeContext('GET', '/api/public/search/results', 'q=%D0%BC%D1%83%D0%B7%D0%B5%D0%B9&city=moskva&type=venues&page=2');

  assert.equal(await handler(context), true);
  assert.deepEqual(calls, ['q=%D0%BC%D1%83%D0%B7%D0%B5%D0%B9&city=moskva&type=venues&page=2']);
  assert.deepEqual(JSON.parse(body[0]!), { generatedAt: 'now', query: 'музей', city: 'moskva', type: 'venues', page: 2, pageSize: 16, sections: {} });
});

test('search handler leaves non-GET and unrelated routes untouched', async () => {
  const handler = createPublicSearchRouteHandler({
    buildSearch: async () => ({ generatedAt: 'now', query: '', items: [] }),
    buildResults: async () => ({ generatedAt: 'now', query: '', city: null, type: 'all', page: 1, pageSize: 16, sections: {} }),
  });

  assert.equal(await handler(makeContext('POST', '/api/public/search').context), false);
  assert.equal(await handler(makeContext('GET', '/api/public/search/other').context), false);
});
