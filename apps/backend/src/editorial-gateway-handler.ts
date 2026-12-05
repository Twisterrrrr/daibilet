import { createHash, timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '@daibilet/db';
import { saveDestinationPdpPayloadSchema, type DestinationPdpType } from '@daibilet/contracts/city-pdp';
import { savePlacePdpDraftPayloadSchema } from '@daibilet/contracts/place-pdp';
import { sendJson } from './http.js';
import { matchPath, type RouteContext } from './routing.js';
import type { TypedRouteHandler } from './validated-handler.js';
import { z } from 'zod';

const pagePath = /^\/api\/editorial\/v1\/event-pages\/([^/]+)$/;
const draftPath = /^\/api\/editorial\/v1\/event-pages\/([^/]+)\/draft$/;
const destinationPath = /^\/api\/editorial\/v1\/destinations\/(cities|regions)\/([^/]+)\/pdp$/;
const placePath = /^\/api\/editorial\/v1\/places\/([^/]+)\/pdp$/;
const revisionsPath = /^\/api\/editorial\/v1\/revisions\/(event-pages|places|cities|regions)\/([^/]+)$/;
const pageDraftSchema = z.object({
  title: z.string().trim().min(1).max(500),
  summary: z.string().trim().max(4000).nullable(),
  content: z.record(z.string(), z.unknown()).superRefine((content, ctx) => {
    const inspect = (value: unknown, path: Array<string | number>) => {
      if (Array.isArray(value)) {
        value.forEach((item, index) => inspect(item, [...path, index]));
      } else if (value && typeof value === 'object') {
        for (const [key, item] of Object.entries(value)) {
          if (key === 'activeEditorialText') continue;
          if (NON_EDITORIAL_KEY.test(key)) {
            ctx.addIssue({ code: 'custom', path: [...path, key], message: 'Field is outside the editorial Gateway contract' });
          }
          inspect(item, [...path, key]);
        }
      }
    };
    inspect(content, []);
  }),
  changeNote: z.string().trim().max(1000).optional(),
}).strict();
const destinationDraftSchema = saveDestinationPdpPayloadSchema
  .pick({ summary: true, heroImageUrl: true, content: true, changeNote: true })
  .strict();
const MAX_BODY_BYTES = 250_000;
const MAX_RESPONSE_BYTES = 350_000;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 120;
const requestBuckets = new Map<string, { startedAt: number; count: number }>();

export interface EditorialGatewayConfig {
  enabled: boolean;
  readToken: string;
  writeToken: string;
}

export interface EditorialGatewaySandboxConfig {
  enabled: boolean;
  sandboxId: string;
  databaseUrl: string;
}

export function validateEditorialGatewayConfig(config: EditorialGatewayConfig): void {
  if (!config.enabled) return;
  const minLength = 32;
  if (config.readToken.length < minLength || config.readToken.trim() !== config.readToken) {
    throw new Error(`Editorial Gateway enabled: DAIBILET_EDITORIAL_READ_TOKEN must be at least ${minLength} characters with no surrounding whitespace`);
  }
  if (config.writeToken.length < minLength || config.writeToken.trim() !== config.writeToken) {
    throw new Error(`Editorial Gateway enabled: DAIBILET_EDITORIAL_WRITE_TOKEN must be at least ${minLength} characters with no surrounding whitespace`);
  }
  if (safeEqualToken(config.readToken, config.writeToken)) {
    throw new Error('Editorial Gateway enabled: read and write credentials must be different');
  }
}

/** Fail closed unless the Gateway is attached to the named loopback disposable database. */
export function validateEditorialGatewaySandboxConfig(config: EditorialGatewaySandboxConfig): void {
  if (!config.enabled) return;
  if (config.sandboxId !== 'isolated-test') {
    throw new Error('Editorial Gateway requires DAIBILET_EDITORIAL_SANDBOX_ID=isolated-test');
  }
  let database: URL;
  try { database = new URL(config.databaseUrl); }
  catch { throw new Error('Editorial Gateway requires the isolated local editorial test database'); }
  if (!['postgres:', 'postgresql:'].includes(database.protocol)
    || !['127.0.0.1', 'localhost', '::1'].includes(database.hostname)
    || database.port !== '5544'
    || database.pathname !== '/daibilet_editorial_test') {
    throw new Error('Editorial Gateway refuses non-isolated database targets');
  }
}
export interface EditorialGatewayDependencies {
  prisma: PrismaClient;
  db: { query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
    transaction<T>(fn: (tx: { query(text: string, params?: unknown[]): Promise<{ rows: any[] }> }) => Promise<T>): Promise<T> };
  config: EditorialGatewayConfig;
  getEventPage(id: string): Promise<any>;
  updateEventPage(id: string, payload: Record<string, unknown>, actorId?: string | null): Promise<any>;
  saveDestinationPdp(type: DestinationPdpType, id: string, payload: unknown, expectedVersion: number): Promise<any>;
  readPlacePdp(id: string): Promise<any>;
  savePlacePdp(id: string, payload: unknown, expectedVersion: number): Promise<any>;
  invalidatePublicCaches(reason: string): void;
}

/** A bounded, separately credentialed editorial surface over existing domain services. */
export function createEditorialGatewayHandler(deps: EditorialGatewayDependencies): TypedRouteHandler {
  return async (context: RouteContext) => {
    if (!context.pathname.startsWith('/api/editorial/v1/')) return false;
    if (!deps.config.enabled) {
      sendGatewayJson(context, { error: 'editorial_gateway_disabled' }, 404);
      return true;
    }
    const write = context.method === 'PATCH' || context.method === 'POST' || context.method === 'DELETE';
    if (!authorized(context, write ? deps.config.writeToken : deps.config.readToken)) {
      sendGatewayJson(context, { error: 'unauthorized' }, 401);
      return true;
    }
    if (!withinRateLimit(context, write)) {
      sendGatewayJson(context, { error: 'rate_limited' }, 429);
      return true;
    }
    if (context.pathname === '/api/editorial/v1/context' && context.method === 'GET') {
      sendGatewayJson(context, {
        apiVersion: 'v1',
        supported: ['event-page read/draft', 'place PDP read/draft', 'city/region PDP read/draft', 'revision history'],
        writePolicy: 'Draft writes only; publishing, SEO, schedule, price, and offer controls are not exposed.',
        sources: {
          eventPages: 'PostgreSQL EventPage + EventPageRevision; supplier Event descriptions are read-only snapshots.',
          cityRegionPdp: 'PostgreSQL DestinationPdpDocument + DestinationPdpRevision.',
          cityHubFlavor: 'Repository JSON/TypeScript registries; read-only and not editable through this API.',
          places: 'PostgreSQL Venue + PdpDocument + PdpDocumentRevision; only DRAFT/REVIEW PDP content is writable.',
        },
      });
      return true;
    }
    if (context.pathname === '/api/editorial/v1/queue' && context.method === 'GET') {
      const limit = Math.max(1, Math.min(30, Number(context.searchParams.get('limit')) || 10));
      const cursor = context.searchParams.get('cursor');
      const rows = await deps.db.query(`
        SELECT page.id, page.slug, page.title, page.status, page."updatedAt",
          COALESCE(rev.version, 0) AS version, city.title AS city, region.title AS region
        FROM "EventPage" page
        LEFT JOIN LATERAL (SELECT version FROM "EventPageRevision" r WHERE r."eventPageId"=page.id ORDER BY version DESC LIMIT 1) rev ON true
        LEFT JOIN "EventPageEvent" link ON link."eventPageId"=page.id AND link.position=0
        LEFT JOIN "Event" event ON event.id=link."eventId"
        LEFT JOIN "City" city ON city.id=event."primaryCityId"
        LEFT JOIN "Region" region ON region.id=city."regionId"
        WHERE page.id > COALESCE($1, '')
          AND page.status IN ('DRAFT', 'REVIEW')
          AND COALESCE(page.content->'activeEditorialText'->>'status', '') <> 'ACTIVE_EDITORIAL_REWRITE'
        ORDER BY page.id LIMIT $2
      `, [cursor, limit + 1]);
      const hasMore = rows.rows.length > limit;
      const items = rows.rows.slice(0, limit).map((row) => ({
        id: row.id, slug: row.slug, title: row.title, status: row.status,
        city: row.city, region: row.region, version: Number(row.version), updatedAt: row.updatedAt,
      }));
      sendGatewayJson(context, { items, nextCursor: hasMore ? items.at(-1)?.id ?? null : null, limit });
      return true;
    }
    if (context.pathname === '/api/editorial/v1/entities' && context.method === 'GET') {
      const type = context.searchParams.get('type') || 'event-pages';
      const cursor = context.searchParams.get('cursor');
      const limit = Math.max(1, Math.min(30, Number(context.searchParams.get('limit')) || 10));
      if (!['event-pages', 'places', 'cities', 'regions'].includes(type)) {
        sendGatewayJson(context, { error: 'invalid_entity_type' }, 400);
        return true;
      }
      const query = type === 'event-pages' ? `
        SELECT page.id, page.slug, page.title, page.status,
          COALESCE(rev.version, 0)::int AS version, page."updatedAt"
        FROM "EventPage" page
        LEFT JOIN LATERAL (SELECT version FROM "EventPageRevision" r WHERE r."eventPageId" = page.id ORDER BY version DESC LIMIT 1) rev ON true
        WHERE page.id > COALESCE($1, '') AND page.status IN ('DRAFT', 'REVIEW')
          AND COALESCE(page.content->'activeEditorialText'->>'status', '') <> 'ACTIVE_EDITORIAL_REWRITE'
        ORDER BY page.id LIMIT $2` : type === 'places' ? `
        SELECT venue.id, venue.slug, venue.title, COALESCE(document.status, 'DRAFT') AS status,
          COALESCE(document.version, 0)::int AS version, venue."updatedAt"
        FROM "Venue" venue LEFT JOIN "PdpDocument" document ON document."venueId" = venue.id
        WHERE venue.id > COALESCE($1, '') ORDER BY venue.id LIMIT $2` : `
        SELECT owner.id, owner.slug, owner.title, COALESCE(document.status, 'DRAFT') AS status,
          COALESCE(document.version, 0)::int AS version, document."updatedAt"
        FROM "${type === 'cities' ? 'City' : 'Region'}" owner
        LEFT JOIN "DestinationPdpDocument" document ON document."${type === 'cities' ? 'cityId' : 'regionId'}" = owner.id
        WHERE owner.id > COALESCE($1, '') ORDER BY owner.id LIMIT $2`;
      const rows = await deps.db.query(query, [cursor, limit + 1]);
      const items = rows.rows.slice(0, limit).map((row) => ({
        id: row.id, slug: row.slug, title: row.title, status: row.status,
        version: Number(row.version), updatedAt: row.updatedAt ?? null,
      }));
      sendGatewayJson(context, { entityType: type, items, nextCursor: rows.rows.length > limit ? items.at(-1)?.id ?? null : null, limit });
      return true;
    }
    const page = matchPath(context.pathname, pagePath);
    const pageDraft = matchPath(context.pathname, draftPath);
    const destination = matchPath(context.pathname, destinationPath);
    const place = matchPath(context.pathname, placePath);
    const revisionMatch = matchPath(context.pathname, revisionsPath);
    if (revisionMatch?.[0] && revisionMatch?.[1] && context.method === 'GET') {
      const [entityType, id] = revisionMatch;
      let revisions: any[] = [];
      if (entityType === 'event-pages') {
        const current = await deps.getEventPage(id);
        if (!current) { sendGatewayJson(context, { error: 'not_found' }, 404); return true; }
        revisions = (current.revisions || []).slice(0, 20).map((item: any) => ({ version: item.version, actorId: item.createdBy ?? item.actorId ?? null, changeNote: item.changeNote ?? null, createdAt: item.createdAt ?? null }));
      } else if (entityType === 'places') {
        const current = await deps.readPlacePdp(id);
        if (!current) { sendGatewayJson(context, { error: 'not_found' }, 404); return true; }
        revisions = current.revisions;
      } else {
        const key = entityType === 'cities' ? { cityId: id } : { regionId: id };
        const owner = entityType === 'cities' ? await deps.prisma.city.findUnique({ where: { id }, select: { id: true } }) : await deps.prisma.region.findUnique({ where: { id }, select: { id: true } });
        if (!owner) { sendGatewayJson(context, { error: 'not_found' }, 404); return true; }
        const current = await deps.prisma.destinationPdpDocument.findUnique({ where: key, select: { revisions: { orderBy: { version: 'desc' }, take: 10, select: { version: true, actorId: true, changeNote: true, createdAt: true } } } });
        revisions = current?.revisions ?? [];
      }
      sendGatewayJson(context, { entityType, id, revisions });
      return true;
    }
    if (page?.[0] && context.method === 'GET') {
      const result = await deps.getEventPage(page[0]);
      if (!result) sendGatewayJson(context, { error: 'event_page_not_found' }, 404);
      else sendGatewayJson(context, toGatewayEventPage(result));
      return true;
    }
    if (place?.[0] && context.method === 'GET') {
      const result = await deps.readPlacePdp(place[0]);
      if (!result) sendGatewayJson(context, { error: 'not_found' }, 404);
      else sendGatewayJson(context, result);
      return true;
    }
    if (place?.[0] && context.method === 'PATCH') {
      const expected = parseIfMatch(context.request.headers['if-match']);
      const body = await parseBoundedJsonBody(savePlacePdpDraftPayloadSchema, context);
      if (expected === null) {
        sendGatewayJson(context, { error: 'version_conflict' }, 409);
        return true;
      }
      try {
        const saved = await deps.savePlacePdp(place[0], body, expected);
        if (!saved) { sendGatewayJson(context, { error: 'not_found' }, 404); return true; }
        const result = await deps.readPlacePdp(place[0]);
        sendGatewayJson(context, result);
      } catch (error) {
        if (getStatusCode(error) === 409) {
          sendGatewayJson(context, { error: 'version_conflict', currentVersion: (error as any).currentVersion ?? null }, 409);
          return true;
        }
        throw error;
      }
      return true;
    }
    if (pageDraft?.[0] && context.method === 'PATCH') {
      const current = await deps.getEventPage(pageDraft[0]);
      if (!current) { sendGatewayJson(context, { error: 'event_page_not_found' }, 404); return true; }
      if (!['DRAFT', 'REVIEW'].includes(String(current.status))) {
        sendGatewayJson(context, { error: 'only_unpublished_drafts_can_be_saved' }, 409);
        return true;
      }
      const expected = parseIfMatch(context.request.headers['if-match']);
      const actual = Number(current.revisions?.[0]?.version ?? 0);
      if (expected === null || expected !== actual) {
        sendGatewayJson(context, { error: 'version_conflict', expectedVersion: expected, currentVersion: actual }, 409);
        return true;
      }
      const body = await parseBoundedJsonBody(pageDraftSchema, context);
      const content = { ...body.content };
      if (Object.hasOwn(current.content ?? {}, 'activeEditorialText')) {
        content.activeEditorialText = current.content.activeEditorialText;
      } else {
        delete content.activeEditorialText;
      }
      try {
        await deps.updateEventPage(pageDraft[0], {
          slug: current.slug, title: body.title, summary: body.summary,
          heroImageUrl: current.heroImageUrl, content,
          seoH1: current.seoH1, seoTitle: current.seoTitle,
          seoDescription: current.seoDescription, canonicalPath: current.canonicalPath,
          expectedVersion: expected,
          changeNote: body.changeNote ? `Editorial Gateway: ${body.changeNote}` : 'Editorial Gateway draft save',
        }, 'editorial-gateway');
      } catch (error) {
        if (getStatusCode(error) === 409) {
          sendGatewayJson(context, { error: 'version_conflict' }, 409);
          return true;
        }
        throw error;
      }
      deps.invalidatePublicCaches('editorial gateway event page draft');
      sendGatewayJson(context, await deps.getEventPage(pageDraft[0]));
      return true;
    }
    if (destination?.[0] && destination?.[1] && context.method === 'PATCH') {
      const type: DestinationPdpType = destination[0] === 'cities' ? 'CITY' : 'REGION';
      const key = type === 'CITY' ? { cityId: destination[1] } : { regionId: destination[1] };
      const current = await deps.prisma.destinationPdpDocument.findUnique({ where: key, select: {
        version: true, summary: true, heroImageUrl: true, seoH1: true, seoTitle: true, seoDescription: true, canonicalPath: true,
      } });
      const expected = parseIfMatch(context.request.headers['if-match']);
      const actual = current?.version ?? 0;
      if (expected === null || expected !== actual) {
        sendGatewayJson(context, { error: 'version_conflict', expectedVersion: expected, currentVersion: actual }, 409);
        return true;
      }
      const body = await parseBoundedJsonBody(destinationDraftSchema, context);
      const payload = {
        ...body,
        summary: body.summary === undefined ? current?.summary ?? null : body.summary,
        heroImageUrl: body.heroImageUrl === undefined ? current?.heroImageUrl ?? null : body.heroImageUrl,
        changeNote: body.changeNote ? `Editorial Gateway: ${body.changeNote}` : 'Editorial Gateway draft save',
        seoH1: current?.seoH1 ?? null,
        seoTitle: current?.seoTitle ?? null,
        seoDescription: current?.seoDescription ?? null,
        canonicalPath: current?.canonicalPath ?? null,
      };
      try {
        const document = await deps.saveDestinationPdp(type, destination[1], payload, expected);
        sendGatewayJson(context, { document: toGatewayDestinationDocument(document) });
      } catch (error) {
        if (getStatusCode(error) === 409) {
          sendGatewayJson(context, { error: 'version_conflict' }, 409);
          return true;
        }
        throw error;
      }
      return true;
    }
    if (destination?.[0] && destination?.[1] && context.method === 'GET') {
      const type = destination[0] === 'cities' ? 'CITY' : 'REGION';
      const key = type === 'CITY' ? { cityId: destination[1] } : { regionId: destination[1] };
      const document = await deps.prisma.destinationPdpDocument.findUnique({
        where: key,
        select: { id: true, summary: true, heroImageUrl: true, content: true,
          status: true, version: true, updatedAt: true, revisions: { orderBy: { version: 'desc' }, take: 10,
            select: { version: true, snapshot: true, changeNote: true, createdAt: true } } },
      });
      sendGatewayJson(context, { document: toGatewayDestinationDocument(document) });
      return true;
    }
    sendGatewayJson(context, { error: 'not_found' }, 404);
    return true;
  };
}

async function parseBoundedJsonBody<Schema extends z.ZodType>(schema: Schema, context: RouteContext): Promise<z.infer<Schema>> {
  const declaredLength = Number(context.request.headers['content-length'] || 0);
  if (declaredLength > MAX_BODY_BYTES) throw Object.assign(new Error('request_body_too_large'), { statusCode: 413 });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of context.request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('request_body_too_large'), { statusCode: 413 });
    chunks.push(buffer);
  }
  let payload: unknown;
  try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('invalid_json_body'), { statusCode: 400 }); }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw Object.assign(new Error('invalid_editorial_payload'), { statusCode: 400 });
  return parsed.data;
}

function authorized(context: RouteContext, configuredToken: string): boolean {
  const header = String(context.request.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!configuredToken || !token) return false;
  const left = createHash('sha256').update(token).digest();
  const right = createHash('sha256').update(configuredToken).digest();
  return timingSafeEqual(left, right);
}

function safeEqualToken(left: string, right: string): boolean {
  const leftDigest = createHash('sha256').update(left).digest();
  const rightDigest = createHash('sha256').update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

function getStatusCode(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const value = (error as { statusCode?: unknown }).statusCode;
  return typeof value === 'number' ? value : null;
}

function sendGatewayJson(context: RouteContext, payload: unknown, statusCode = 200): void {
  const body = JSON.stringify(payload);
  if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) {
    sendJson(context.response, { error: 'editorial_response_too_large' }, { statusCode: 413 });
    return;
  }
  context.response.writeHead(statusCode, {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, PATCH, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization, if-match',
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  context.response.end(body);
}

function toGatewayEventPage(page: any) {
  return {
    id: page.id,
    slug: page.slug,
    title: page.title,
    summary: page.summary,
    heroImageUrl: page.heroImageUrl,
    status: page.status,
    sourceEventCount: page.sourceEventCount,
    sourceEvents: stripNonEditorialFields(page.sourceEvents),
    content: stripNonEditorialFields(page.content),
    version: Number(page.version ?? page.revisions?.[0]?.version ?? 0),
    updatedAt: page.updatedAt ?? null,
    revisions: (page.revisions || []).slice(0, 20).map((revision: any) => ({
      version: revision.version,
      changeNote: revision.changeNote ?? null,
      actorId: revision.actorId ?? revision.createdBy ?? null,
      createdAt: revision.createdAt ?? null,
    })),
  };
}

const NON_EDITORIAL_KEY = /^(?:activeEditorialText|seo.*|canonical.*|indexable|publishedAt|status|price.*|offer.*|schedule.*|session.*|ticket.*|actorId|createdBy|sourceSnapshot)$/iu;

function stripNonEditorialFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNonEditorialFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !NON_EDITORIAL_KEY.test(key))
    .map(([key, item]) => [key, stripNonEditorialFields(item)]));
}

function toGatewayDestinationDocument(document: any) {
  if (!document) return null;
  return {
    id: document.id,
    summary: document.summary,
    heroImageUrl: document.heroImageUrl,
    content: document.content,
    status: document.status,
    version: document.version,
    updatedAt: document.updatedAt,
    revisions: (document.revisions || []).slice(0, 20).map((revision: any) => ({
      version: revision.version,
      changeNote: revision.changeNote,
      actorId: revision.actorId,
      createdAt: revision.createdAt,
    })),
  };
}

function parseIfMatch(value: string | string[] | undefined): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const match = String(raw || '').match(/^"?(\d+)"?$/u);
  return match ? Number(match[1]) : null;
}

function withinRateLimit(context: RouteContext, write: boolean): boolean {
  const now = Date.now();
  const bearer = String(context.request.headers.authorization || '').slice('Bearer '.length).trim();
  const key = createHash('sha256').update(bearer).digest('hex');
  let bucket = requestBuckets.get(key);
  if (!bucket || now - bucket.startedAt >= RATE_WINDOW_MS) bucket = { startedAt: now, count: 0 };
  bucket.count += 1;
  requestBuckets.set(key, bucket);
  if (requestBuckets.size > 10_000) {
    for (const [entryKey, value] of requestBuckets) if (now - value.startedAt >= RATE_WINDOW_MS) requestBuckets.delete(entryKey);
  }
  return bucket.count <= (write ? Math.floor(RATE_LIMIT / 4) : RATE_LIMIT);
}
