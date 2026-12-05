import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { createEditorialGatewayHandler, validateEditorialGatewayConfig, validateEditorialGatewaySandboxConfig } from './editorial-gateway-handler.js';
import type { RouteContext } from './routing.js';

function requestContext(pathname: string, method = 'GET', options: { token?: string; body?: unknown; ifMatch?: string } = {}) {
  const request = Readable.from(options.body === undefined ? [] : [JSON.stringify(options.body)]) as Readable & { headers: Record<string, string> };
  request.headers = { authorization: options.token ? `Bearer ${options.token}` : '', 'if-match': options.ifMatch || '' };
  const url = new URL(pathname, 'http://localhost');
  let statusCode = 0;
  let responseBody = '';
  const response = {
    writeHead(code: number) { statusCode = code; },
    end(value?: string) { responseBody = value || ''; },
  };
  return {
    context: { pathname: url.pathname, method, request, response, searchParams: url.searchParams } as unknown as RouteContext,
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
    async readPlacePdp() { return null; },
    async savePlacePdp() { return null; },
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

test('enabled gateway requires two distinct long credentials and errors never include secrets', () => {
  validateEditorialGatewayConfig({ enabled: false, readToken: '', writeToken: '' });
  const readToken = 'R'.repeat(32);
  const writeToken = 'W'.repeat(32);
  validateEditorialGatewayConfig({ enabled: true, readToken, writeToken });
  for (const config of [
    { enabled: true, readToken: '', writeToken },
    { enabled: true, readToken, writeToken: '' },
    { enabled: true, readToken: 'short', writeToken },
    { enabled: true, readToken, writeToken: readToken },
  ]) {
    assert.throws(() => validateEditorialGatewayConfig(config), (error: unknown) => {
      const message = (error as Error).message;
      assert.equal(message.includes(readToken), false);
      assert.equal(message.includes(writeToken), false);
      return true;
    });
  }
});

test('enabled Gateway refuses every database except the isolated loopback test database', () => {
  validateEditorialGatewaySandboxConfig({ enabled: false, sandboxId: '', databaseUrl: '' });
  validateEditorialGatewaySandboxConfig({ enabled: true, sandboxId: 'isolated-test', databaseUrl: 'postgresql://editor:secret@127.0.0.1:5544/daibilet_editorial_test?schema=public' });
  for (const config of [
    { enabled: true, sandboxId: 'isolated-test', databaseUrl: 'postgresql://editor:secret@db.prod.internal:5432/daibilet' },
    { enabled: true, sandboxId: 'production', databaseUrl: 'postgresql://editor:secret@127.0.0.1:5544/daibilet_editorial_test' },
  ]) {
    assert.throws(() => validateEditorialGatewaySandboxConfig(config), (error: unknown) => {
      const message = (error as Error).message;
      assert.equal(message.includes('secret'), false);
      return true;
    });
  }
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

test('EventPage Gateway reads omit SEO, commercial, marker, and revision snapshot fields', async () => {
  const handler = createEditorialGatewayHandler(dependencies({
    async getEventPage() {
      return {
        id: 'page-safe', slug: 'safe', title: 'Safe', summary: 'Editorial', status: 'DRAFT', version: 3,
        seoTitle: 'Private SEO', canonicalPath: '/private', isIndexable: true,
        content: { sections: [{ id: 'intro', text: 'Text', activeEditorialText: { status: 'ACTIVE_EDITORIAL_REWRITE' }, offer: { price: 100 } }] },
        sourceEvents: [{ title: 'Source', sourceDescription: 'Fact', schedule: ['secret'] }],
        revisions: [{ version: 3, actorId: 'editorial-gateway', changeNote: 'Saved', content: { text: 'snapshot' }, sourceSnapshot: { internal: true } }],
      };
    },
  }));
  const request = requestContext('/api/editorial/v1/event-pages/page-safe', 'GET', { token: 'read-secret' });
  await handler(request.context);
  const body = request.result().body;
  assert.equal(request.result().statusCode, 200);
  assert.equal(Object.hasOwn(body, 'seoTitle'), false);
  assert.equal(Object.hasOwn(body, 'canonicalPath'), false);
  assert.deepEqual(body.content, { sections: [{ id: 'intro', text: 'Text' }] });
  assert.deepEqual(body.sourceEvents, [{ title: 'Source', sourceDescription: 'Fact' }]);
  assert.deepEqual(body.revisions, [{ version: 3, actorId: 'editorial-gateway', changeNote: 'Saved', createdAt: null }]);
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

test('event page draft cannot create a rewrite marker when current page has none', async () => {
  let savedContent: Record<string, unknown> | undefined;
  const handler = createEditorialGatewayHandler(dependencies({
    async getEventPage() { return { id: 'page-2', slug: 'page', title: 'Old', summary: null, status: 'DRAFT', content: { sections: [] }, revisions: [{ version: 1 }] }; },
    async updateEventPage(_id: string, payload: Record<string, unknown>) { savedContent = payload.content as Record<string, unknown>; return null; },
  }));
  const patch = requestContext('/api/editorial/v1/event-pages/page-2/draft', 'PATCH', {
    token: 'write-secret', ifMatch: '1', body: { title: 'New', summary: null, content: { sections: [], activeEditorialText: { status: 'ACTIVE_EDITORIAL_REWRITE', version: 99 } } },
  });
  await handler(patch.context);
  assert.equal(patch.result().statusCode, 200);
  assert.equal(Object.hasOwn(savedContent ?? {}, 'activeEditorialText'), false);
});

test('destination PDP rejects unsafe hero image URLs using the shared Admin schema', async () => {
  let writes = 0;
  const handler = createEditorialGatewayHandler(dependencies({
    prisma: { destinationPdpDocument: { async findUnique() { return null; } } },
    async saveDestinationPdp() { writes += 1; return null; },
  }));
  for (const heroImageUrl of ['javascript:alert(1)', '//evil.example/image.jpg', 'ftp://example.com/image.jpg']) {
    const patch = requestContext('/api/editorial/v1/destinations/cities/city-1/pdp', 'PATCH', {
      token: 'write-secret', ifMatch: '0', body: { heroImageUrl, content: { introText: 'Draft' } },
    });
    await assert.rejects(async () => { await handler(patch.context); }, /invalid_editorial_payload/);
  }
  assert.equal(writes, 0);
});

test('city and region PDP reads return document null when no draft exists', async () => {
  const handler = createEditorialGatewayHandler(dependencies({
    prisma: { destinationPdpDocument: { async findUnique() { return null; } } },
  }));
  for (const ownerType of ['cities', 'regions']) {
    const request = requestContext(`/api/editorial/v1/destinations/${ownerType}/test-id/pdp`, 'GET', { token: 'read-secret' });
    await handler(request.context);
    assert.equal(request.result().statusCode, 200);
    assert.deepEqual(request.result().body, { document: null });
  }
});

test('Places PDP uses strict draft fields, version matching, and bounded revisions', async () => {
  let writes = 0;
  let savedPayload: Record<string, unknown> | undefined;
  const handler = createEditorialGatewayHandler(dependencies({
    async readPlacePdp() { return { place: { id: 'place-1', title: 'Place' }, document: { variant: 'museum', version: 2 }, revisions: [{ version: 2, actorId: 'editorial-gateway', changeNote: 'saved' }] }; },
    async savePlacePdp(_id: string, payload: Record<string, unknown>, expectedVersion: number) {
      if (expectedVersion !== 2) throw Object.assign(new Error('version_conflict'), { statusCode: 409 });
      writes += 1; savedPayload = payload; return {};
    },
  }));
  const unsafe = requestContext('/api/editorial/v1/places/place-1/pdp', 'PATCH', {
    token: 'write-secret', ifMatch: '2', body: { variant: 'museum', content: { summary: 'draft', seoTitle: 'bad' }, status: 'READY', price: 4 },
  });
  await assert.rejects(async () => { await handler(unsafe.context); }, /invalid_editorial_payload/);
  assert.equal(writes, 0);

  const conversionAttempt = requestContext('/api/editorial/v1/places/place-1/pdp', 'PATCH', {
    token: 'write-secret', ifMatch: '2', body: { variant: 'museum', content: { conversion: { mode: 'events', primaryAction: 'view_events', targetEventId: 'event-1' }, summary: 'draft' } },
  });
  await assert.rejects(async () => { await handler(conversionAttempt.context); }, /invalid_editorial_payload/);
  assert.equal(writes, 0);

  const conflict = requestContext('/api/editorial/v1/places/place-1/pdp', 'PATCH', {
    token: 'write-secret', ifMatch: '1', body: { variant: 'museum', content: { summary: 'draft' } },
  });
  await handler(conflict.context);
  assert.equal(conflict.result().statusCode, 409);
  assert.equal(writes, 0);

  const safe = requestContext('/api/editorial/v1/places/place-1/pdp', 'PATCH', {
    token: 'write-secret', ifMatch: '2', body: { variant: 'museum', content: { summary: 'draft' }, changeNote: 'edit' },
  });
  await handler(safe.context);
  assert.equal(safe.result().statusCode, 200);
  assert.equal(writes, 1);
  assert.equal(savedPayload?.changeNote, 'edit');
  assert.equal(Object.hasOwn(safe.result().body, 'seoTitle'), false);

  for (const imageUrl of ['javascript:alert(1)', '//evil.example/image.jpg', 'ftp://example.com/image.jpg', 'https://', 'https://user:pass@example.com/image.jpg']) {
    const unsafeUrl = requestContext('/api/editorial/v1/places/place-1/pdp', 'PATCH', {
      token: 'write-secret', ifMatch: '2', body: { variant: 'museum', content: { sections: [{ kind: 'about', id: 'about', title: 'About', body: '', items: [{ title: 'Item', imageUrl }] }] } },
    });
    await assert.rejects(async () => { await handler(unsafeUrl.context); }, /invalid_editorial_payload/);
  }
  assert.equal(writes, 1);
});

test('editorial entity listing exposes bounded testable collections', async () => {
  const handler = createEditorialGatewayHandler(dependencies({
    db: { async query(_sql: string, params: unknown[]) { return { rows: Array.from({ length: Number(params[1]) }, (_, index) => ({ id: `id-${index}`, slug: `slug-${index}`, title: `Title ${index}`, status: 'DRAFT', version: 0 })) }; } },
  }));
  const request = requestContext('/api/editorial/v1/entities?type=places&limit=2', 'GET', { token: 'read-secret' });
  await handler(request.context);
  assert.equal(request.result().statusCode, 200);
  assert.equal(request.result().body.entityType, 'places');
  assert.equal(request.result().body.items.length, 2);
  assert.equal(request.result().body.nextCursor, 'id-1');
});

test('editorial access cannot publish or modify SEO, schedules, prices, or offers', async () => {
  let eventWrites = 0;
  let destinationWrites = 0;
  const handler = createEditorialGatewayHandler(dependencies({
    async getEventPage() { return { id: 'page-guard', slug: 'page-guard', title: 'Draft', summary: null, status: 'DRAFT', content: { sections: [] }, revisions: [{ version: 1 }] }; },
    async updateEventPage() { eventWrites += 1; },
    prisma: { destinationPdpDocument: { async findUnique() { return null; } } },
    async saveDestinationPdp() { destinationWrites += 1; return null; },
  }));
  const publish = requestContext('/api/editorial/v1/event-pages/page-guard/publish', 'POST', { token: 'write-secret', body: {} });
  await handler(publish.context);
  assert.equal(publish.result().statusCode, 404);

  const eventAttempt = requestContext('/api/editorial/v1/event-pages/page-guard/draft', 'PATCH', {
    token: 'write-secret', ifMatch: '1',
    body: { title: 'Changed', summary: null, content: { sections: [] }, status: 'READY', seoTitle: 'Injected', sessions: [], price: 1, offers: [] },
  });
  await assert.rejects(async () => { await handler(eventAttempt.context); }, /invalid_editorial_payload/);
  const nestedCommercialAttempt = requestContext('/api/editorial/v1/event-pages/page-guard/draft', 'PATCH', {
    token: 'write-secret', ifMatch: '1', body: { title: 'Changed', summary: null, content: { sections: [], offers: [{ price: 10 }], schedule: [] } },
  });
  await assert.rejects(async () => { await handler(nestedCommercialAttempt.context); }, /invalid_editorial_payload/);
  const destinationAttempt = requestContext('/api/editorial/v1/destinations/cities/city-guard/pdp', 'PATCH', {
    token: 'write-secret', ifMatch: '0',
    body: { content: { introText: 'Draft' }, seoTitle: 'Injected', isIndexable: true, sessions: [], price: 1, offers: [] },
  });
  await assert.rejects(async () => { await handler(destinationAttempt.context); }, /invalid_editorial_payload/);
  assert.equal(eventWrites, 0);
  assert.equal(destinationWrites, 0);
});

test('gateway bounds response size and returns a small error body', async () => {
  const handler = createEditorialGatewayHandler(dependencies({
    async getEventPage() { return { id: 'page-large', content: { text: 'x'.repeat(400_000) } }; },
  }));
  const request = requestContext('/api/editorial/v1/event-pages/page-large', 'GET', { token: 'read-secret' });
  await handler(request.context);
  assert.equal(request.result().statusCode, 413);
  assert.deepEqual(request.result().body, { error: 'editorial_response_too_large' });
});

test('draft PATCH responses apply the same response byte limit as GET', async () => {
  let reads = 0;
  let writes = 0;
  const handler = createEditorialGatewayHandler(dependencies({
    async getEventPage() {
      reads += 1;
      return reads === 1
        ? { id: 'page-patch-large', slug: 'large', title: 'Before', summary: null, status: 'DRAFT', content: {}, revisions: [{ version: 1 }] }
        : { id: 'page-patch-large', slug: 'large', title: 'After', summary: null, status: 'DRAFT', content: { text: 'x'.repeat(400_000) }, revisions: [{ version: 2 }] };
    },
    async updateEventPage() { writes += 1; return null; },
  }));
  const request = requestContext('/api/editorial/v1/event-pages/page-patch-large/draft', 'PATCH', {
    token: 'write-secret', ifMatch: '1', body: { title: 'After', summary: null, content: { sections: [] } },
  });
  await handler(request.context);
  assert.equal(writes, 1);
  assert.equal(request.result().statusCode, 413);
  assert.deepEqual(request.result().body, { error: 'editorial_response_too_large' });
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
