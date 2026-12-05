import { timingSafeEqual, createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { savePlacePdpDraftPayloadSchema } from '@daibilet/contracts/place-pdp';
import { z } from 'zod';

export interface EditorialMcpConfig {
  enabled: boolean;
  sandboxId: string;
  gatewayUrl: string;
  gatewayReadToken: string;
  gatewayWriteToken: string;
  clientReadToken: string;
  clientWriteToken: string;
}

type Scope = 'read' | 'write';

export function validateEditorialMcpConfig(config: EditorialMcpConfig): void {
  if (!config.enabled) return;
  const minLength = 32;
  const tokenNames: Array<[string, string]> = [
    ['DAIBILET_EDITORIAL_READ_TOKEN', config.gatewayReadToken],
    ['DAIBILET_EDITORIAL_WRITE_TOKEN', config.gatewayWriteToken],
    ['DAIBILET_EDITORIAL_MCP_READ_TOKEN', config.clientReadToken],
    ['DAIBILET_EDITORIAL_MCP_WRITE_TOKEN', config.clientWriteToken],
  ];
  for (const [name, token] of tokenNames) {
    if (token.length < minLength || token.trim() !== token) {
      throw new Error(`Editorial MCP enabled: ${name} must be at least ${minLength} characters with no surrounding whitespace`);
    }
  }
  if ([config.gatewayReadToken, config.gatewayWriteToken, config.clientReadToken, config.clientWriteToken]
    .some((token, index, tokens) => tokens.slice(index + 1).some((other) => safeEqual(token, other)))) {
    throw new Error('Editorial MCP credentials must all be distinct');
  }
  if (config.sandboxId !== 'isolated-test') {
    throw new Error('Editorial MCP requires DAIBILET_EDITORIAL_SANDBOX_ID=isolated-test');
  }
  let target: URL;
  try { target = new URL(config.gatewayUrl); }
  catch { throw new Error('Editorial MCP requires a valid DAIBILET_EDITORIAL_API_URL'); }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.search || target.hash) {
    throw new Error('Editorial MCP API URL must use HTTP(S) and contain no credentials, query, or fragment');
  }
  if (/(^|\.)daibilet\.ru$/iu.test(target.hostname) && !/(^|[-.])sandbox([-.]|$)/iu.test(target.hostname)) {
    throw new Error('Editorial MCP refuses a production Daibilet API hostname');
  }
  if (target.protocol !== 'https:' && !isLoopback(target.hostname)) {
    throw new Error('Editorial MCP requires HTTPS for non-local Gateway endpoints');
  }
}

export function createEditorialMcpServer(config: EditorialMcpConfig, scope: Scope, fetcher: typeof fetch = fetch): McpServer {
  const server = new McpServer({ name: 'daibilet-editorial-gateway', version: '1.1.0' });
  const callGateway = async (path: string, method: 'GET' | 'PATCH' = 'GET', body?: unknown, version?: number) => {
    if (method === 'PATCH' && scope !== 'write') throw new Error('write_scope_required');
    const token = method === 'PATCH' ? config.gatewayWriteToken : config.gatewayReadToken;
    const response = await fetcher(new URL(`/api/editorial/v1${path}`, config.gatewayUrl), {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(version === undefined ? {} : { 'if-match': String(version) }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000),
    });
    const payload = await response.json().catch(() => ({ error: 'invalid_gateway_response' }));
    if (!response.ok) throw new Error(`gateway_http_${response.status}:${JSON.stringify(payload)}`);
    return payload;
  };
  const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: { result: value } });
  const readAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const writeAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
  const idSchema = z.object({ id: z.string().trim().min(1).max(160) }).strict();

  server.registerTool('get_editorial_context', { description: 'Read editorial sources, supported operations, and access limits.', inputSchema: z.object({}), annotations: readAnnotations }, async () => result(await callGateway('/context')));
  server.registerTool('list_editorial_entities', { description: 'List a bounded page of test editorial entities.', inputSchema: z.object({ type: z.enum(['event-pages', 'places', 'cities', 'regions']), limit: z.number().int().min(1).max(30).optional(), cursor: z.string().max(160).optional() }).strict(), annotations: readAnnotations }, async ({ type, limit, cursor }) => {
    const query = new URLSearchParams({ type, ...(limit === undefined ? {} : { limit: String(limit) }), ...(cursor ? { cursor } : {}) });
    return result(await callGateway(`/entities?${query}`));
  });
  server.registerTool('get_eventpage', { description: 'Read an EventPage draft and its recent revision metadata.', inputSchema: idSchema, annotations: readAnnotations }, async ({ id }) => result(await callGateway(`/event-pages/${encodeURIComponent(id)}`)));
  server.registerTool('save_eventpage_draft', { description: 'Save only an EventPage draft. Never publish.', inputSchema: z.object({ id: idSchema.shape.id, version: z.number().int().nonnegative(), title: z.string().trim().min(1).max(500), summary: z.string().trim().max(4000).nullable(), content: z.record(z.string(), z.unknown()), changeNote: z.string().trim().max(1000).optional() }).strict(), annotations: writeAnnotations }, async ({ id, version, title, summary, content, changeNote }) => result(await callGateway(`/event-pages/${encodeURIComponent(id)}/draft`, 'PATCH', { title, summary, content, ...(changeNote ? { changeNote } : {}) }, version)));
  server.registerTool('get_place_pdp', { description: 'Read a Place source record, canonical PDP draft, and recent revision metadata.', inputSchema: idSchema, annotations: readAnnotations }, async ({ id }) => result(await callGateway(`/places/${encodeURIComponent(id)}/pdp`)));
  server.registerTool('save_place_pdp_draft', { description: 'Save only a Place PDP draft. Conversion target, status, SEO, and commercial fields cannot be changed.', inputSchema: z.object({ id: idSchema.shape.id, version: z.number().int().nonnegative(), ...savePlacePdpDraftPayloadSchema.shape }).strict(), annotations: writeAnnotations }, async ({ id, version, variant, content, changeNote }) => result(await callGateway(`/places/${encodeURIComponent(id)}/pdp`, 'PATCH', { variant, content, ...(changeNote ? { changeNote } : {}) }, version)));
  for (const type of ['cities', 'regions'] as const) {
    const singular = type === 'cities' ? 'city' : 'region';
    server.registerTool(`get_${singular}_pdp`, { description: `Read a ${singular} PDP draft and recent revision metadata.`, inputSchema: idSchema, annotations: readAnnotations }, async ({ id }) => result(await callGateway(`/destinations/${type}/${encodeURIComponent(id)}/pdp`)));
    server.registerTool(`save_${singular}_pdp_draft`, { description: `Save only a ${singular} PDP draft. SEO and publication controls are excluded.`, inputSchema: z.object({ id: idSchema.shape.id, version: z.number().int().nonnegative(), summary: z.string().trim().max(3000).nullable().optional(), heroImageUrl: z.string().max(2048).nullable().optional(), content: z.record(z.string(), z.unknown()), changeNote: z.string().trim().max(1000).optional() }).strict(), annotations: writeAnnotations }, async ({ id, version, ...body }) => result(await callGateway(`/destinations/${type}/${encodeURIComponent(id)}/pdp`, 'PATCH', body, version)));
  }
  server.registerTool('get_revision_history', { description: 'Read the bounded revision history for one editorial entity.', inputSchema: z.object({ entityType: z.enum(['event-pages', 'places', 'cities', 'regions']), id: idSchema.shape.id }).strict(), annotations: readAnnotations }, async ({ entityType, id }) => result(await callGateway(`/revisions/${entityType}/${encodeURIComponent(id)}`)));
  return server;
}

export function createEditorialMcpHandler(config: EditorialMcpConfig, fetcher: typeof fetch = fetch) {
  validateEditorialMcpConfig(config);
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (!config.enabled || request.url?.split('?')[0] !== '/mcp') {
      response.writeHead(404).end();
      return;
    }
    const scope = authorizeClient(request.headers.authorization, config);
    if (!scope) {
      response.writeHead(401, { 'www-authenticate': 'Bearer realm="daibilet-editorial-mcp"' }).end();
      return;
    }
    if (!['GET', 'POST', 'DELETE'].includes(request.method || '')) {
      response.writeHead(405, { allow: 'GET, POST, DELETE' }).end();
      return;
    }
    const mcpHandler = createMcpHandler(() => createEditorialMcpServer(config, scope, fetcher));
    try {
      const nodeHandler = toNodeHandler(mcpHandler, { maxRequestBodySize: 250_000 }) as (req: IncomingMessage, res: ServerResponse) => Promise<void>;
      await nodeHandler(request, response);
    } finally {
      await mcpHandler.close();
    }
  };
}

export function startEditorialMcpServer(env: NodeJS.ProcessEnv = process.env) {
  const config: EditorialMcpConfig = {
    enabled: env.DAIBILET_EDITORIAL_MCP_ENABLED === '1',
    sandboxId: env.DAIBILET_EDITORIAL_SANDBOX_ID || '',
    gatewayUrl: env.DAIBILET_EDITORIAL_API_URL || '',
    gatewayReadToken: env.DAIBILET_EDITORIAL_READ_TOKEN || '',
    gatewayWriteToken: env.DAIBILET_EDITORIAL_WRITE_TOKEN || '',
    clientReadToken: env.DAIBILET_EDITORIAL_MCP_READ_TOKEN || '',
    clientWriteToken: env.DAIBILET_EDITORIAL_MCP_WRITE_TOKEN || '',
  };
  validateEditorialMcpConfig(config);
  if (!config.enabled) throw new Error('Set DAIBILET_EDITORIAL_MCP_ENABLED=1 to start the isolated Editorial MCP adapter');
  const host = env.DAIBILET_EDITORIAL_MCP_HOST || '127.0.0.1';
  const port = Number(env.DAIBILET_EDITORIAL_MCP_PORT || '4101');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DAIBILET_EDITORIAL_MCP_PORT');
  const handler = createEditorialMcpHandler(config);
  const server = createServer((request, response) => void handler(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  }));
  server.listen(port, host);
  return server;
}

function authorizeClient(header: string | string[] | undefined, config: EditorialMcpConfig): Scope | null {
  const value = Array.isArray(header) ? header[0] : header;
  const match = String(value || '').match(/^Bearer\s+(.+)$/iu);
  if (!match) return null;
  const token = match[1]?.trim() || "";
  if (safeEqual(token, config.clientWriteToken)) return 'write';
  if (safeEqual(token, config.clientReadToken)) return 'read';
  return null;
}

function safeEqual(left: string, right: string): boolean {
  const a = createHash('sha256').update(left).digest();
  const b = createHash('sha256').update(right).digest();
  return timingSafeEqual(a, b);
}

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '::1' || hostname.startsWith('127.');
}
