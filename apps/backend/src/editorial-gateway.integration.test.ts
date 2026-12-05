import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { prisma, disconnectPrisma } from '@daibilet/db';
import { saveDestinationPdpDraft } from './destination-pdp-handler.js';
import { createEditorialGatewayHandler } from './editorial-gateway-handler.js';
import { createEditorialMcpHandler } from './editorial-gateway-mcp.js';
import { getEditorialEventPage, updateAdminEventPage } from './event-pages.js';
import { emptyPdpContent, readEditorialPlacePdp, saveEditorialPlacePdpDraft } from './pdp-documents.js';
import type { RouteContext } from './routing.js';

const databaseUrl = new URL(process.env.DATABASE_URL || 'http://invalid');
if (!['127.0.0.1', 'localhost'].includes(databaseUrl.hostname) || databaseUrl.port !== '5544' || databaseUrl.pathname !== '/daibilet_editorial_test') {
  throw new Error('Editorial Gateway integration tests require the isolated local daibilet_editorial_test database on port 5544');
}

function requestContext(pathname: string, method: string, token: string, body?: unknown, version?: number) {
  const request = Readable.from(body === undefined ? [] : [JSON.stringify(body)]) as Readable & { headers: Record<string, string> };
  request.headers = { authorization: `Bearer ${token}`, 'if-match': version === undefined ? '' : String(version) };
  let statusCode = 0;
  let responseBody = '';
  const response = { writeHead(code: number) { statusCode = code; }, end(value?: string) { responseBody = value || ''; } };
  const url = new URL(`http://localhost${pathname}`);
  const context = { pathname: url.pathname, method, request, response, searchParams: url.searchParams } as unknown as RouteContext;
  return { context, result: () => ({ statusCode, body: JSON.parse(responseBody || '{}') }) };
}

test('four editorial entity types complete read, draft save, reread, revision, and stale-version conflict', async () => {
  const readToken = `read-${randomUUID()}-${randomUUID()}`;
  const writeToken = `write-${randomUUID()}-${randomUUID()}`;
  const region = await prisma.region.create({ data: { slug: `gw-region-${randomUUID()}`, title: 'Gateway test region' }, select: { id: true } });
  const city = await prisma.city.create({ data: { slug: `gw-city-${randomUUID()}`, title: 'Gateway test city', regionId: region.id }, select: { id: true } });
  const venue = await prisma.venue.create({ data: { slug: `gw-place-${randomUUID()}`, title: 'Gateway test place', placeType: 'MUSEUM' as never }, select: { id: true } });
  const eventPage = await prisma.eventPage.create({ data: { slug: `gw-event-${randomUUID()}`, title: 'Gateway test event', summary: 'Before', content: { sections: [] }, status: 'DRAFT' }, select: { id: true } });
  const handler = createEditorialGatewayHandler({
    prisma,
    db: prismaDbAdapter(),
    config: { enabled: true, readToken, writeToken },
    getEventPage: (id) => getEditorialEventPage(prismaDbAdapter(), id),
    updateEventPage: (id, payload, actorId) => updateAdminEventPage(prismaDbAdapter(), id, payload, actorId ?? null),
    saveDestinationPdp: (type, id, payload, expectedVersion) => saveDestinationPdpDraft(prisma, type, id, payload as never, expectedVersion, 'editorial-gateway'),
    readPlacePdp: (id) => readEditorialPlacePdp(prismaDbAdapter(), id),
    savePlacePdp: (id, payload, expectedVersion) => saveEditorialPlacePdpDraft(prismaDbAdapter(), id, payload as never, expectedVersion),
    invalidatePublicCaches() {},
  });
  const invoke = async (path: string, method: string, body?: unknown, version?: number, token = method === 'PATCH' ? writeToken : readToken) => {
    const request = requestContext(path, method, token, body, version);
    await handler(request.context);
    return request.result();
  };
  try {
    for (const type of ['event-pages', 'places', 'cities', 'regions']) {
      const listing = await invoke(`/api/editorial/v1/entities?type=${type}&limit=30`, 'GET');
      assert.equal(listing.statusCode, 200, `${type} list`);
    }

    const eventPath = `/api/editorial/v1/event-pages/${eventPage.id}`;
    const eventBefore = await invoke(eventPath, 'GET');
    assert.equal(eventBefore.statusCode, 200);
    const eventVersion = eventBefore.body.revisions[0]?.version ?? 0;
    const eventSave = await invoke(`${eventPath}/draft`, 'PATCH', { title: 'Edited event title', summary: 'Edited summary', content: { sections: [{ id: 'about', text: 'Edited' }] }, changeNote: 'stage 1.1 test' }, eventVersion);
    assert.equal(eventSave.statusCode, 200);
    const eventAfter = await invoke(eventPath, 'GET');
    assert.equal(eventAfter.body.title, 'Edited event title');
    assert.equal(Object.hasOwn(eventAfter.body, 'seoTitle'), false);
    assert.equal(Buffer.byteLength(JSON.stringify(eventAfter.body), 'utf8') < 350_000, true);
    const eventHistory = await invoke(`/api/editorial/v1/revisions/event-pages/${eventPage.id}`, 'GET');
    assert.equal(eventHistory.body.revisions[0].actorId, 'editorial-gateway');
    assert.match(eventHistory.body.revisions[0].changeNote, /stage 1\.1 test/u);
    const eventRace = await Promise.all([
      invoke(`${eventPath}/draft`, 'PATCH', { title: 'Concurrent A', summary: null, content: { sections: [] } }, eventAfter.body.version),
      invoke(`${eventPath}/draft`, 'PATCH', { title: 'Concurrent B', summary: null, content: { sections: [] } }, eventAfter.body.version),
    ]);
    assert.deepEqual(eventRace.map((response) => response.statusCode).sort(), [200, 409]);
    assert.equal((await invoke(`${eventPath}/draft`, 'PATCH', { title: 'Stale', summary: null, content: { sections: [] } }, eventVersion)).statusCode, 409);

    const placePath = `/api/editorial/v1/places/${venue.id}/pdp`;
    const placeBefore = await invoke(placePath, 'GET');
    assert.equal(placeBefore.statusCode, 200);
    const placeDraftContent = editorialPlaceDraftContent();
    const placeRace = await Promise.all([
      invoke(placePath, 'PATCH', { variant: 'museum', content: { ...placeDraftContent, summary: 'Concurrent A' } }, 0),
      invoke(placePath, 'PATCH', { variant: 'museum', content: { ...placeDraftContent, summary: 'Concurrent B' } }, 0),
    ]);
    assert.deepEqual(placeRace.map((response) => response.statusCode).sort(), [200, 409]);
    const placeAfterRace = await invoke(placePath, 'GET');
    assert.equal(placeAfterRace.body.document.version, 1);
    const conversion = { mode: 'events', label: '', primaryAction: 'view_events', targetEventId: 'existing-commercial-event', externalUrl: 'https://tickets.example.test' };
    await prisma.pdpDocument.update({ where: { venueId: venue.id }, data: { content: { ...(placeAfterRace.body.document.content as object), conversion } } });
    const placeReadWithConversion = await invoke(placePath, 'GET');
    assert.equal(Object.hasOwn(placeReadWithConversion.body.document.content, 'conversion'), false);
    const placeSave = await invoke(placePath, 'PATCH', { variant: 'museum', content: { ...placeDraftContent, summary: 'Edited place summary' }, changeNote: 'stage 1.1 test' }, placeAfterRace.body.document.version);
    assert.equal(placeSave.statusCode, 200);
    const placeAfter = await invoke(placePath, 'GET');
    assert.equal(placeAfter.body.document.content.summary, 'Edited place summary');
    const persistedPlace = await prisma.pdpDocument.findUniqueOrThrow({ where: { venueId: venue.id }, select: { content: true } });
    assert.deepEqual((persistedPlace.content as Record<string, unknown>).conversion, conversion);
    const placeHistory = await invoke(`/api/editorial/v1/revisions/places/${venue.id}`, 'GET');
    assert.equal(placeHistory.body.revisions[0].actorId, 'editorial-gateway');
    assert.match(placeHistory.body.revisions[0].changeNote, /stage 1\.1 test/u);
    assert.equal((await invoke(placePath, 'PATCH', { variant: 'museum', content: placeDraftContent }, 0)).statusCode, 409);

    for (const [type, id] of [['cities', city.id], ['regions', region.id]] as const) {
      const path = `/api/editorial/v1/destinations/${type}/${id}/pdp`;
      const before = await invoke(path, 'GET');
      assert.equal(before.statusCode, 200);
      assert.equal(before.body.document, null);
      const createRace = await Promise.all([
        invoke(path, 'PATCH', { summary: `Concurrent A ${type}`, content: { introText: `Concurrent A ${type}` } }, 0),
        invoke(path, 'PATCH', { summary: `Concurrent B ${type}`, content: { introText: `Concurrent B ${type}` } }, 0),
      ]);
      assert.deepEqual(createRace.map((response) => response.statusCode).sort(), [200, 409]);
      const afterCreateRace = await invoke(path, 'GET');
      assert.equal(afterCreateRace.body.document.version, 1);
      const saved = await invoke(path, 'PATCH', { summary: `Edited ${type} summary`, content: { introText: `Edited ${type}` }, changeNote: 'stage 1.1 test' }, afterCreateRace.body.document.version);
      assert.equal(saved.statusCode, 200);
      const after = await invoke(path, 'GET');
      assert.equal(after.body.document.content.introText, `Edited ${type}`);
      const history = await invoke(`/api/editorial/v1/revisions/${type}/${id}`, 'GET');
      assert.equal(history.body.revisions[0].actorId, 'editorial-gateway');
      assert.match(history.body.revisions[0].changeNote, /stage 1\.1 test/u);
      assert.equal((await invoke(path, 'PATCH', { content: { introText: 'Stale' } }, 0)).statusCode, 409);
    }

    await runMcpE2e(handler, { eventPageId: eventPage.id, placeId: venue.id, cityId: city.id, regionId: region.id }, readToken, writeToken);
  } finally {
    await prisma.eventPage.delete({ where: { id: eventPage.id } });
    await prisma.pdpDocument.deleteMany({ where: { venueId: venue.id } });
    await prisma.venue.delete({ where: { id: venue.id } });
    await prisma.destinationPdpDocument.deleteMany({ where: { OR: [{ cityId: city.id }, { regionId: region.id }] } });
    await prisma.city.delete({ where: { id: city.id } });
    await prisma.region.delete({ where: { id: region.id } });
    await disconnectPrisma();
  }
});

function prismaDbAdapter() {
  return {
    query: (text: string, params?: unknown[]) => prisma.$queryRawUnsafe(text, ...(params || [])).then((rows) => ({ rows: rows as any[] })),
    async transaction<T>(callback: (tx: { query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }> }) => Promise<T>) {
      return prisma.$transaction(async (tx) => callback({
        query: (text, params) => tx.$queryRawUnsafe(text, ...(params || [])).then((rows) => ({ rows: rows as any[] })),
      }));
    },
  };
}

function editorialPlaceDraftContent() {
  const { conversion: _conversion, ...content } = emptyPdpContent('museum');
  return content;
}

async function runMcpE2e(gatewayHandler: ReturnType<typeof createEditorialGatewayHandler>, ids: Record<string, string>, gatewayReadToken: string, gatewayWriteToken: string) {
  const clientReadToken = `mcp-read-${randomUUID()}-${randomUUID()}`;
  const clientWriteToken = `mcp-write-${randomUUID()}-${randomUUID()}`;
  const apiServer = createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const context = {
      pathname: url.pathname,
      method: request.method || 'GET',
      request,
      response,
      searchParams: url.searchParams,
    } as unknown as RouteContext;
    void Promise.resolve(gatewayHandler(context)).then((handled) => {
      if (!handled && !response.headersSent) response.writeHead(404).end();
    }).catch((error: unknown) => {
      if (!response.headersSent) response.writeHead(500);
      response.end(JSON.stringify({ error: error instanceof Error ? error.message : 'gateway_error' }));
    });
  });
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  const apiAddress = apiServer.address();
  if (!apiAddress || typeof apiAddress === 'string') throw new Error('Expected ephemeral Gateway API port');
  const config = {
    enabled: true,
    sandboxId: 'isolated-test',
    gatewayUrl: `http://127.0.0.1:${apiAddress.port}`,
    gatewayReadToken,
    gatewayWriteToken,
    clientReadToken,
    clientWriteToken,
  };
  const mcpHandler = createEditorialMcpHandler(config);
  const mcpServer = createServer((request, response) => void mcpHandler(request, response));
  await new Promise<void>((resolve) => mcpServer.listen(0, '127.0.0.1', resolve));
  const mcpAddress = mcpServer.address();
  if (!mcpAddress || typeof mcpAddress === 'string') throw new Error('Expected ephemeral MCP port');
  const client = new Client({ name: 'editorial-sandbox-integration', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcpAddress.port}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${clientWriteToken}` } },
  });
  try {
    await client.connect(transport);
    const tools = await client.listTools();
    assert.equal(tools.tools.length, 11);
    await callMcpTool(client, 'get_editorial_context', {});
    for (const [type, id] of Object.entries({ 'event-pages': ids.eventPageId, places: ids.placeId, cities: ids.cityId, regions: ids.regionId })) {
      const listing = await callMcpTool(client, 'list_editorial_entities', { type, limit: 30 });
      assert.equal(listing.items.some((item: any) => item.id === id), true, `${type} list includes fixture`);
      let version = 0;
      if (type === 'event-pages') {
        const current = await callMcpTool(client, 'get_eventpage', { id });
        version = current.version;
        await callMcpTool(client, 'save_eventpage_draft', { id, version, title: 'MCP edited event', summary: 'MCP summary', content: { sections: [{ id: 'about', text: 'MCP edited copy' }] }, changeNote: 'MCP E2E' });
      } else if (type === 'places') {
        const current = await callMcpTool(client, 'get_place_pdp', { id });
        version = current.document?.version ?? 0;
        await callMcpTool(client, 'save_place_pdp_draft', { id, version, variant: current.document?.variant ?? 'museum', content: { summary: 'MCP edited place copy' }, changeNote: 'MCP E2E' });
      } else {
        const current = await callMcpTool(client, `get_${type === 'cities' ? 'city' : 'region'}_pdp`, { id });
        version = current.document?.version ?? 0;
        await callMcpTool(client, `save_${type === 'cities' ? 'city' : 'region'}_pdp_draft`, { id, version, content: { introText: `MCP edited ${type}` }, changeNote: 'MCP E2E' });
      }
      const history = await callMcpTool(client, 'get_revision_history', { entityType: type, id });
      assert.equal(history.revisions[0].actorId, 'editorial-gateway');
      assert.match(history.revisions[0].changeNote, /MCP E2E/u);
      if (type === 'event-pages') {
        const reread = await callMcpTool(client, 'get_eventpage', { id });
        assert.equal(reread.title, 'MCP edited event');
      } else if (type === 'places') {
        const reread = await callMcpTool(client, 'get_place_pdp', { id });
        assert.equal(reread.document.content.summary, 'MCP edited place copy');
      } else {
        const reread = await callMcpTool(client, `get_${type === 'cities' ? 'city' : 'region'}_pdp`, { id });
        assert.equal(reread.document.content.introText, `MCP edited ${type}`);
      }
      const stale = await client.callTool({ name: type === 'event-pages'
        ? 'save_eventpage_draft'
        : type === 'places'
          ? 'save_place_pdp_draft'
          : `save_${type === 'cities' ? 'city' : 'region'}_pdp_draft`, arguments: type === 'event-pages'
            ? { id, version, title: 'Stale', summary: null, content: { sections: [] } }
            : type === 'places'
              ? { id, version, variant: 'museum', content: { summary: 'Stale' } }
              : { id, version, content: { introText: 'Stale' } } });
      assert.equal(stale.isError, true, `${type} stale MCP save conflicts`);
    }
  } finally {
    await client.close();
    await new Promise<void>((resolve, reject) => mcpServer.close((error) => error ? reject(error) : resolve()));
    await new Promise<void>((resolve, reject) => apiServer.close((error) => error ? reject(error) : resolve()));
  }
}

async function callMcpTool(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(result.isError, undefined, `${name} returned an MCP error: ${JSON.stringify(result.content)}`);
  const text = result.content.find((item) => item.type === 'text')?.text;
  assert.equal(typeof text, 'string', `${name} returned no text content`);
  return JSON.parse(text as string);
}
