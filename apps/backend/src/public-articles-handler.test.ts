import assert from 'node:assert/strict';
import test from 'node:test';

import { createPublicArticlesRouteHandler } from './public-articles-handler.js';
import type { RouteContext } from './routing.js';

function makeContext(method: string, pathname: string, query = '') {
  const body: string[] = [];
  const statuses: number[] = [];
  const context = {
    method,
    pathname,
    route: `${method} ${pathname}`,
    searchParams: new URLSearchParams(query),
    response: {
      writeHead: (status: number) => statuses.push(status),
      end: (value: string) => body.push(value),
    },
  } as unknown as RouteContext;
  return { context, body, statuses };
}

test('article list preserves current query mapping and public JSON contract', async () => {
  const calls: unknown[] = [];
  const handler = createPublicArticlesRouteHandler({
    buildArticlesList: async (options) => { calls.push(options); return { items: [] }; },
    buildArticlePage: async () => null,
  });
  const { context, body, statuses } = makeContext('GET', '/api/public/articles', 'citySlug=moskva&includeBroad=1&limit=24');

  assert.equal(await handler(context), true);
  assert.deepEqual(calls, [{ citySlug: 'moskva', includeBroad: true, limit: 24 }]);
  assert.deepEqual(JSON.parse(body[0]!), { items: [] });
  assert.deepEqual(statuses, [200]);
});

test('article detail decodes slug and preserves missing-article 404 contract', async () => {
  const calls: string[] = [];
  const handler = createPublicArticlesRouteHandler({
    buildArticlesList: async () => ({ items: [] }),
    buildArticlePage: async (slug) => { calls.push(slug); return null; },
  });
  const { context, body, statuses } = makeContext('GET', '/api/public/articles/%D1%82%D0%B5%D1%81%D1%82');

  assert.equal(await handler(context), true);
  assert.deepEqual(calls, ['тест']);
  assert.deepEqual(JSON.parse(body[0]!), { error: 'article_not_found' });
  assert.deepEqual(statuses, [404]);
});

test('article handler leaves unrelated methods and routes untouched', async () => {
  const handler = createPublicArticlesRouteHandler({
    buildArticlesList: async () => ({ items: [] }),
    buildArticlePage: async () => null,
  });
  assert.equal(await handler(makeContext('POST', '/api/public/articles').context), false);
  assert.equal(await handler(makeContext('GET', '/api/public/articles/one/two').context), false);
});
