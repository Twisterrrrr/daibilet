import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createEditorialMcpHandler, validateEditorialMcpConfig, type EditorialMcpConfig } from './editorial-gateway-mcp.js';

const config: EditorialMcpConfig = {
  enabled: true,
  sandboxId: 'isolated-test',
  gatewayUrl: 'http://127.0.0.1:5545',
  gatewayReadToken: 'gateway-read-secret-value-0123456789',
  gatewayWriteToken: 'gateway-write-secret-value-0123456789',
  clientReadToken: 'client-read-secret-value-0123456789',
  clientWriteToken: 'client-write-secret-value-0123456789',
};

test('Editorial MCP requires isolated test configuration and separate strong credentials', () => {
  validateEditorialMcpConfig(config);
  assert.throws(() => validateEditorialMcpConfig({ ...config, sandboxId: 'production' }), /isolated-test/);
  assert.throws(() => validateEditorialMcpConfig({ ...config, gatewayUrl: 'https://api.daibilet.ru' }), /production/);
  assert.doesNotThrow(() => validateEditorialMcpConfig({ ...config, gatewayUrl: 'https://editorial-sandbox.daibilet.ru' }));
  assert.throws(() => validateEditorialMcpConfig({ ...config, clientReadToken: 'short' }), /32 characters/);
  assert.throws(() => validateEditorialMcpConfig({ ...config, clientWriteToken: config.clientReadToken }), /distinct/);
});

test('MCP exposes the editorial tools and maps read/write scopes to separate Gateway credentials', async () => {
  const requests: Array<{ path: string; method: string; authorization: string; version: string | null }> = [];
  const handler = createEditorialMcpHandler(config, async (input, init) => {
    const url = new URL(String(input));
    requests.push({ path: url.pathname, method: String(init?.method || 'GET'), authorization: String(new Headers(init?.headers).get('authorization')), version: new Headers(init?.headers).get('if-match') });
    return Response.json(url.pathname.endsWith('/context') ? { supported: ['drafts'] } : { document: { version: 2 }, revisions: [] });
  });
  const http = createServer((request, response) => void handler(request, response));
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('Expected ephemeral HTTP port');
  const endpoint = new URL(`http://127.0.0.1:${address.port}/mcp`);
  const connect = async (token: string) => {
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { authorization: `Bearer ${token}` } } });
    await client.connect(transport);
    return client;
  };
  try {
    const readClient = await connect(config.clientReadToken);
    const tools = await readClient.listTools();
    assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), [
      'get_city_pdp', 'get_editorial_context', 'get_eventpage', 'get_place_pdp', 'get_region_pdp',
      'get_revision_history', 'list_editorial_entities', 'save_city_pdp_draft', 'save_eventpage_draft',
      'save_place_pdp_draft', 'save_region_pdp_draft',
    ].sort());
    const context = await readClient.callTool({ name: 'get_editorial_context', arguments: {} });
    assert.equal(context.isError, undefined);
    const deniedWrite = await readClient.callTool({ name: 'save_place_pdp_draft', arguments: { id: 'place-1', version: 1, variant: 'museum', content: { summary: 'draft' } } });
    assert.equal(deniedWrite.isError, true);
    assert.equal(requests.some((request) => request.method === 'PATCH'), false);
    await readClient.close();

    const writeClient = await connect(config.clientWriteToken);
    await writeClient.callTool({ name: 'save_place_pdp_draft', arguments: { id: 'place-1', version: 2, variant: 'museum', content: { summary: 'draft' } } });
    await writeClient.close();
    assert.deepEqual(requests.map((request) => [request.method, request.authorization, request.version]), [
      ['GET', `Bearer ${config.gatewayReadToken}`, null],
      ['PATCH', `Bearer ${config.gatewayWriteToken}`, '2'],
    ]);
  } finally {
    await new Promise<void>((resolve, reject) => http.close((error) => error ? reject(error) : resolve()));
  }
});
