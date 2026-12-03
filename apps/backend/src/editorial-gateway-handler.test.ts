import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { createEditorialGatewayHandler } from './editorial-gateway-handler.js';
import type { RouteContext } from './routing.js';

function requestContext(pathname: string, method = 'GET', options: { token?: string; body?: unknown; ifMatch?: string } = {}) {
  const request = Readable.from(options.body === undefined ? [] : [JSON.stringify(options.body)]) as Readable & { headers: Record<string, string> };
  request.headers = { authorization: options.token ? `Bearer ${options.token}` : '', 'if-match': options.ifMatch || '' };
  let statusCode = 0;
  let responseBody = '';
  const response = {
    writeHead(code: number) { statusCode = code; },
    end(value?: string) { responseBody = value || ''; },
  };
  return {
    context: { pathname, method, request, response } as unknown as RouteContext,
    result: () => ({ statusCode, body: JSON.parse(responseBody || '{}') }),
  };
}

function dependencies(overrides: Record<string, unknown> = {}) {
  return {
    config: { enabled: true, readToken: 'read-secret', writeToken: 'write-secret' },
    prisma: { destinationPdpDocument: { async findUnique() { return null; } } },
    db: { async query() { return { rows: [] }; }, async transaction(fn: (tx: unknown) => unknown) { return fn(this); } },
    async getEventPage() { return null; },
    async updateEventPage() { return null; },
    invalidatePublicCaches() {},
    ...overrides,
  } as never;
}

test('editorial gateway is independently disabled and read credentials cannot write', async () => {
  const disabled = requestContext('/api/editorial/v1/context');
  await createEditorialGatewayHandler(dependencies({ config: { enabled: false, readToken: 'r', writeToken: 'w' } }))(disabled.context);
  assert.equal(disabled.result().statusCode, 404);

  const noWriteScope = requestContext('/api/editorial/v1/event-pages/page-1/draft', 'PATCH', { token: 'read-secret' });
  await createEditorialGatewayHandler(dependencies())(noWriteScope.context);
  assert.equal(noWriteScope.result().statusCode, 401);
});

test('event page reads require read token and expose no buyer/order routes', async () => {
  let reads = 0;
  const handler = createEditorialGatewayHandler(dependencies({ async getEventPage() { reads += 1; return { id: 'page-1' }; } }));
  const denied = requestContext('/api/editorial/v1/event-pages/page-1');
  await handler(denied.context);
  assert.equal(denied.result().statusCode, 401);
  assert.equal(reads, 0);
  const orders = requestContext('/api/editorial/v1/orders', 'GET', { token: 'read-secret' });
  await handler(orders.context);
  assert.equal(orders.result().statusCode, 404);
});

test('event page draft requires matching If-Match version before domain write', async () => {
  let writes = 0;
  let writtenPayload: Record<string, unknown> | undefined;
  const handler = createEditorialGatewayHandler(dependencies({
    async getEventPage() { return { id: 'page-1', slug: 'page', title: 'Old', summary: null, status: 'DRAFT', content: { sections: [], activeEditorialText: { status: 'ACTIVE_EDITORIAL_REWRITE', version: 2 } }, revisions: [{ version: 4 }] }; },
    async updateEventPage(_id: string, payload: Record<string, unknown>) { writes += 1; writtenPayload = payload; return { id: 'page-1' }; },
  }));
  const conflict = requestContext('/api/editorial/v1/event-pages/page-1/draft', 'PATCH', {
    token: 'write-secret', ifMatch: '3', body: { title: 'New', summary: null, content: { sections: [] } },
  });
  await handler(conflict.context);
  assert.equal(conflict.result().statusCode, 409);
  assert.equal(writes, 0);

  const updated = requestContext('/api/editorial/v1/event-pages/page-1/draft', 'PATCH', {
    token: 'write-secret', ifMatch: '4', body: { title: 'New', summary: null, content: { sections: [] } },
  });
  await handler(updated.context);
  assert.equal(updated.result().statusCode, 200);
  assert.equal(writes, 1);
  assert.equal(writtenPayload?.expectedVersion, 4);
  assert.deepEqual((writtenPayload?.content as Record<string, unknown>).activeEditorialText, { status: 'ACTIVE_EDITORIAL_REWRITE', version: 2 });
});

test('city PDP draft uses optimistic version and rejects SEO/canonical mass assignment', async () => {
  let writes = 0;
  let savedPayload: Record<string, unknown> | undefined;
  const handler = createEditorialGatewayHandler(dependencies({
    prisma: { destinationPdpDocument: { async findUnique() { return { version: 2, seoH1: 'Stable H1', seoTitle: 'Stable title', seoDescription: null, canonicalPath: '/cities/perm' }; } } },
    async saveDestinationPdp(_type: unknown, _id: string, payload: Record<string, unknown>) { writes += 1; savedPayload = payload; return { version: 3 }; },
  }));
  const unsafe = requestContext('/api/editorial/v1/destinations/cities/city-1/pdp', 'PATCH', {
    token: 'write-secret', ifMatch: '2', body: { content: { introText: 'Draft' }, canonicalPath: '/elsewhere' },
  });
  await assert.rejects(async () => { await handler(unsafe.context); }, /invalid_editorial_payload/);
  assert.equal(writes, 0);

  const safe = requestContext('/api/editorial/v1/destinations/cities/city-1/pdp', 'PATCH', {
    token: 'write-secret', ifMatch: '2', body: { content: { introTitle: 'Пермь', introText: 'Draft' }, summary: 'Draft summary' },
  });
  await handler(safe.context);
  assert.equal(safe.result().statusCode, 200);
  assert.equal(writes, 1);
  assert.equal(savedPayload?.canonicalPath, '/cities/perm');
  assert.equal(savedPayload?.seoH1, 'Stable H1');
});
