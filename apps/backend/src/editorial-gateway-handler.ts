import { createHash, timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '@daibilet/db';
import type { DestinationPdpType } from '@daibilet/contracts/city-pdp';
import { sendJson } from './http.js';
import { matchPath, type RouteContext } from './routing.js';
import type { TypedRouteHandler } from './validated-handler.js';
import { z } from 'zod';

const pagePath = /^\/api\/editorial\/v1\/event-pages\/([^/]+)$/;
const draftPath = /^\/api\/editorial\/v1\/event-pages\/([^/]+)\/draft$/;
const destinationPath = /^\/api\/editorial\/v1\/destinations\/(cities|regions)\/([^/]+)\/pdp$/;
const pageDraftSchema = z.object({
  title: z.string().trim().min(1).max(500),
  summary: z.string().trim().max(4000).nullable(),
  content: z.record(z.string(), z.unknown()),
  changeNote: z.string().trim().max(1000).optional(),
}).strict();
const destinationDraftSchema = z.object({
  summary: z.string().trim().max(3000).nullable().optional(),
  heroImageUrl: z.string().trim().max(2048).nullable().optional(),
  content: z.record(z.string(), z.unknown()),
  changeNote: z.string().trim().max(1000).nullable().optional(),
}).strict();
const MAX_BODY_BYTES = 250_000;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 120;
const requestBuckets = new Map<string, { startedAt: number; count: number }>();

export interface EditorialGatewayConfig {
  enabled: boolean;
  readToken: string;
  writeToken: string;
}
export interface EditorialGatewayDependencies {
  prisma: PrismaClient;
  db: { query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
    transaction<T>(fn: (tx: { query(text: string, params?: unknown[]): Promise<{ rows: any[] }> }) => Promise<T>): Promise<T> };
  config: EditorialGatewayConfig;
  getEventPage(id: string): Promise<any>;
  updateEventPage(id: string, payload: Record<string, unknown>, actorId?: string | null): Promise<any>;
  saveDestinationPdp(type: DestinationPdpType, id: string, payload: unknown, expectedVersion: number): Promise<any>;
  invalidatePublicCaches(reason: string): void;
}

/** A bounded, separately credentialed editorial surface over existing domain services. */
export function createEditorialGatewayHandler(deps: EditorialGatewayDependencies): TypedRouteHandler {
  return async (context: RouteContext) => {
    if (!context.pathname.startsWith('/api/editorial/v1/')) return false;
    if (!deps.config.enabled) {
      sendJson(context.response, { error: 'editorial_gateway_disabled' }, { statusCode: 404 });
      return true;
    }
    const write = context.method === 'PATCH' || context.method === 'POST' || context.method === 'DELETE';
    if (!authorized(context, write ? deps.config.writeToken : deps.config.readToken)) {
      sendJson(context.response, { error: 'unauthorized' }, { statusCode: 401 });
      return true;
    }
    if (!withinRateLimit(context, write)) {
      sendJson(context.response, { error: 'rate_limited' }, { statusCode: 429 });
      return true;
    }
    if (context.pathname === '/api/editorial/v1/context' && context.method === 'GET') {
      sendJson(context.response, {
        apiVersion: 'v1',
        supported: ['event-page read/draft', 'city/region PDP read/draft'],
        writePolicy: 'Draft writes only; publishing and SEO/indexability controls are not exposed.',
        sources: {
          eventPages: 'PostgreSQL EventPage + EventPageRevision; supplier Event descriptions are read-only snapshots.',
          cityRegionPdp: 'PostgreSQL DestinationPdpDocument + DestinationPdpRevision.',
          cityHubFlavor: 'Repository JSON/TypeScript registries; read-only and not editable through this API.',
          placeEditorialPacks: 'Repository data; read-only and not editable through this API.',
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
      sendJson(context.response, { items, nextCursor: hasMore ? items.at(-1)?.id ?? null : null, limit });
      return true;
    }
    const page = matchPath(context.pathname, pagePath);
    const pageDraft = matchPath(context.pathname, draftPath);
    const destination = matchPath(context.pathname, destinationPath);
    if (page?.[0] && context.method === 'GET') {
      const result = await deps.getEventPage(page[0]);
      if (!result) sendJson(context.response, { error: 'event_page_not_found' }, { statusCode: 404 });
      else sendJson(context.response, result);
      return true;
    }
    if (pageDraft?.[0] && context.method === 'PATCH') {
      const current = await deps.getEventPage(pageDraft[0]);
      if (!current) { sendJson(context.response, { error: 'event_page_not_found' }, { statusCode: 404 }); return true; }
      if (!['DRAFT', 'REVIEW'].includes(String(current.status))) {
        sendJson(context.response, { error: 'only_unpublished_drafts_can_be_saved' }, { statusCode: 409 });
        return true;
      }
      const expected = parseIfMatch(context.request.headers['if-match']);
      const actual = Number(current.revisions?.[0]?.version ?? 0);
      if (expected === null || expected !== actual) {
        sendJson(context.response, { error: 'version_conflict', expectedVersion: expected, currentVersion: actual }, { statusCode: 409 });
        return true;
      }
      const body = await parseBoundedJsonBody(pageDraftSchema, context);
      const content = body.content as Record<string, unknown>;
      if (current.content?.activeEditorialText) {
        content.activeEditorialText = current.content.activeEditorialText;
      }
      const updated = await deps.updateEventPage(pageDraft[0], {
        slug: current.slug, title: body.title, summary: body.summary,
        heroImageUrl: current.heroImageUrl, content,
        seoH1: current.seoH1, seoTitle: current.seoTitle,
        seoDescription: current.seoDescription, canonicalPath: current.canonicalPath,
        expectedVersion: expected,
        changeNote: body.changeNote ? `Editorial Gateway: ${body.changeNote}` : 'Editorial Gateway draft save',
      }, 'editorial-gateway');
      deps.invalidatePublicCaches('editorial gateway event page draft');
      sendJson(context.response, updated);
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
        sendJson(context.response, { error: 'version_conflict', expectedVersion: expected, currentVersion: actual }, { statusCode: 409 });
        return true;
      }
      const body = await parseBoundedJsonBody(destinationDraftSchema, context);
      const payload = {
        ...body,
        summary: body.summary === undefined ? current?.summary ?? null : body.summary,
        heroImageUrl: body.heroImageUrl === undefined ? current?.heroImageUrl ?? null : body.heroImageUrl,
        changeNote: body.changeNote ?? 'Editorial Gateway draft save',
        seoH1: current?.seoH1 ?? null,
        seoTitle: current?.seoTitle ?? null,
        seoDescription: current?.seoDescription ?? null,
        canonicalPath: current?.canonicalPath ?? null,
      };
      const document = await deps.saveDestinationPdp(type, destination[1], payload, expected);
      sendJson(context.response, { document });
      return true;
    }
    if (destination?.[0] && destination?.[1] && context.method === 'GET') {
      const type = destination[0] === 'cities' ? 'CITY' : 'REGION';
      const key = type === 'CITY' ? { cityId: destination[1] } : { regionId: destination[1] };
      const document = await deps.prisma.destinationPdpDocument.findUnique({
        where: key,
        select: { id: true, summary: true, heroImageUrl: true, content: true, seoH1: true, seoTitle: true,
          seoDescription: true, status: true, version: true, updatedAt: true, revisions: { orderBy: { version: 'desc' }, take: 10,
            select: { version: true, snapshot: true, changeNote: true, createdAt: true } } },
      });
      sendJson(context.response, { document });
      return true;
    }
    sendJson(context.response, { error: 'not_found' }, { statusCode: 404 });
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
