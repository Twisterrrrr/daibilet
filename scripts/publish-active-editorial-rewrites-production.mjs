#!/usr/bin/env node
/**
 * Publish existing active editorial rewrites that still qualify for indexing.
 *
 * Dry-run is the default. --apply uses the standard EventPage admin domain
 * functions, keeps all routes and links untouched, and rolls back the whole
 * publication transaction if any live guard changes or fails. Use
 * --event-page-ids=id1,id2 to scope the pass. --allow-local-production permits
 * a loopback production DB on port 5437 and requires an explicit ID list.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { editorialPlainText, editorialSourceHash } from '../apps/backend/src/editorial-text.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportDir = path.join(root, 'data/ticketscloud/editorial/reports');
const args = new Map(process.argv.slice(2).map((raw) => {
  const [key, ...rest] = raw.replace(/^--/u, '').split('=');
  return [key, rest.length ? rest.join('=') : true];
}));
const outputPath = args.has('report')
  ? path.resolve(root, String(args.get('report')))
  : path.join(reportDir, 'eventpage-index-ready-preflight-2026-12-03.json');
if (!outputPath.startsWith(`${path.resolve(reportDir)}${path.sep}`)) {
  throw new Error('--report must point inside data/ticketscloud/editorial/reports');
}
const apply = args.has('apply');
const allowLocalProduction = args.has('allow-local-production');
const requestedIds = args.has('event-page-ids')
  ? String(args.get('event-page-ids')).split(',').map((value) => value.trim()).filter(Boolean)
  : [];
if (new Set(requestedIds).size !== requestedIds.length || requestedIds.some((id) => !/^[0-9a-f-]{36}$/iu.test(id))) {
  throw new Error('Invalid or duplicate --event-page-ids value');
}
if (requestedIds.length > 100) throw new Error('--event-page-ids is limited to 100 pages');

function loadRootEnv() {
  const envPath = path.join(root, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/u)) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    const at = text.indexOf('=');
    if (at < 1) continue;
    const key = text.slice(0, at).trim();
    const value = text.slice(at + 1).trim().replace(/^['"]|['"]$/gu, '');
    if (process.env[key] == null) process.env[key] = value;
  }
}

function rewriteText(content) {
  return (Array.isArray(content?.sections) ? content.sections : [])
    .filter((section) => !/^(?:Практическая информация|Даты и билеты|Где и когда)$/iu.test(String(section?.title || '').trim()))
    .map((section) => editorialPlainText(section?.body || (Array.isArray(section?.items) ? section.items.join('\n') : '')))
    .filter(Boolean)
    .join('\n\n');
}

function meaningfulParagraphs(text) {
  return text.split(/\n\s*\n/u)
    .map((value) => value.replace(/[#*_>`]/gu, '').trim())
    .filter((value) => value.length >= 80).length;
}

const pagesSql = `
  SELECT page.id, page.slug, page.title, page.summary, page."heroImageUrl", page.content,
    page."seoH1", page."seoTitle", page."seoDescription", page."canonicalPath",
    page.status, page."isIndexable", page."publishedAt", page."updatedAt",
    COALESCE(links.items, '[]'::jsonb) AS links,
    COALESCE(sources.items, '[]'::jsonb) AS sources,
    COALESCE(routes.items, '[]'::jsonb) AS routes,
    EXISTS (
      SELECT 1 FROM "EventPageEvent" link
      JOIN "Event" event ON event.id = link."eventId"
      JOIN "EventOffer" offer ON offer."eventId" = event.id AND offer.active IS TRUE
      WHERE link."eventPageId" = page.id
        AND upper(coalesce(event.status::text, '')) <> 'HIDDEN'
        AND (
          (upper(event.kind::text) = 'OPEN_DATE'
            AND (event."openDateValidTo" IS NULL OR event."openDateValidTo" >= now()))
          OR EXISTS (
            SELECT 1 FROM "EventSession" session
            WHERE session."eventId" = event.id AND session."isActive" IS NOT FALSE
              AND session."cancelledAt" IS NULL
              AND lower(coalesce(session."sourceStatus", '')) NOT IN
                ('widget_blocked', 'paused', 'suspended', 'stopped', 'cancelled', 'canceled', 'draft', 'hidden', 'stand_by', 'closed', 'sales_closed', 'sale_closed', 'not_for_sale')
              AND (
                (session."startsAt" IS NOT NULL AND session."startsAt" >= now() - interval '15 minutes')
                OR (session."startsAt" IS NOT NULL AND session."endsAt" IS NOT NULL
                  AND session."startsAt" < now() AND session."endsAt" >= now()
                  AND session."endsAt" - session."startsAt" < interval '36 hours')
                OR lower(coalesce(session."sourceStatus", '')) IN ('open_date', 'widget')
              )
          )
        )
    ) AS "hasSaleableProduct",
    EXISTS (
      SELECT 1 FROM "EventPageRoute" owner
      WHERE owner.path = '/events/' || page.slug AND owner."eventPageId" <> page.id
    ) AS "routeConflict"
  FROM "EventPage" page
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object(
      'eventId', event.id, 'position', link.position, 'role', link.role,
      'sourceSnapshot', link."sourceSnapshot") ORDER BY link.position, link."createdAt") AS items
    FROM "EventPageEvent" link JOIN "Event" event ON event.id = link."eventId"
    WHERE link."eventPageId" = page.id
  ) links ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('eventId', event.id,
      'description', COALESCE(NULLIF(BTRIM(override.description), ''), event.description))
      ORDER BY event.id) AS items
    FROM "EventPageEvent" link JOIN "Event" event ON event.id = link."eventId"
    LEFT JOIN "EventOverride" override ON override."eventId" = event.id
    WHERE link."eventPageId" = page.id
  ) sources ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('path', route.path, 'kind', route.kind, 'source', route.source)
      ORDER BY route.path, route.kind) AS items
    FROM "EventPageRoute" route WHERE route."eventPageId" = page.id
  ) routes ON true
  WHERE page.content #>> '{activeEditorialText,status}' = 'ACTIVE_EDITORIAL_REWRITE'
    AND page.status = 'DRAFT'
  ORDER BY page.slug
`;

function auditPage(page) {
  const blockers = [];
  const marker = page.content?.activeEditorialText || {};
  const path = `/events/${page.slug}`;
  const links = Array.isArray(page.links) ? page.links : [];
  const routes = Array.isArray(page.routes) ? page.routes : [];
  const sources = Array.isArray(page.sources) ? page.sources : [];
  const rewrite = rewriteText(page.content);
  const sourceHashes = [...new Set(sources
    .filter((source) => editorialPlainText(source.description))
    .map((source) => editorialSourceHash(source.description)))].sort();
  const currentSourceHash = sourceHashes.length === 1
    ? sourceHashes[0]
    : sourceHashes.length > 1 ? editorialSourceHash(sourceHashes.join('\n')) : null;
  const markerSourceHash = marker.rewriteSourceHash ?? marker.sourceHash ?? page.content?.sourceArchive?.rewriteSourceHash ?? page.content?.sourceArchive?.sourceHash ?? null;
  const matchingRoutes = routes.filter((route) => route.path === path);
  if (page.isIndexable !== false || page.publishedAt || page.canonicalPath && page.canonicalPath !== path) blockers.push('unexpected_existing_publication_state');
  if (marker.status !== 'ACTIVE_EDITORIAL_REWRITE' || marker.originalArchived !== true) blockers.push('active_marker_or_archive_missing');
  if (!page.slug || !page.title || !rewrite) blockers.push('required_page_content_missing');
  if (meaningfulParagraphs(rewrite) < 2) blockers.push('fewer_than_two_substantive_paragraphs');
  if (/\bEventPage\b/iu.test(rewrite)) blockers.push('internal_term_in_editorial_text');
  if (!Number.isFinite(Number(marker.qualityScore)) || Number(marker.qualityScore) < 90) blockers.push('quality_score_below_90');
  if (!currentSourceHash || markerSourceHash !== currentSourceHash) blockers.push('effective_source_hash_mismatch');
  if (!links.length) blockers.push('no_linked_event_ids');
  if (!matchingRoutes.some((route) => route.kind === 'CANDIDATE')) blockers.push('owned_candidate_route_missing');
  if (routes.some((route) => route.kind === 'CANDIDATE' && route.path !== path)) blockers.push('noncanonical_candidate_route');
  if (page.routeConflict) blockers.push('route_owned_by_another_page');
  if (links.some((link) => !link.eventId)) blockers.push('invalid_event_link');
  if (!page.hasSaleableProduct) blockers.push('no_active_saleable_product');
  return {
    eventPageId: page.id, slug: page.slug, url: path, title: page.title,
    sourceEventIds: links.map((link) => link.eventId), activeSaleableProduct: page.hasSaleableProduct,
    qualityScore: Number(marker.qualityScore), meaningfulParagraphs: meaningfulParagraphs(rewrite),
    currentSourceHash, markerSourceHash, routeKind: matchingRoutes.map((route) => route.kind),
    editorialReady: blockers.filter((item) => ['fewer_than_two_substantive_paragraphs','internal_term_in_editorial_text','quality_score_below_90'].includes(item)).length === 0,
    importReady: blockers.filter((item) => ['effective_source_hash_mismatch','no_linked_event_ids','invalid_event_link'].includes(item)).length === 0,
    indexReady: blockers.length === 0,
    blockers,
  };
}

async function main() {
  loadRootEnv();
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const databaseUrl = new URL(process.env.DATABASE_URL);
  const isLocalProdDb = allowLocalProduction && databaseUrl.pathname === '/daibilet'
    && ['127.0.0.1', 'localhost'].includes(databaseUrl.hostname) && databaseUrl.port === '5437';
  const isTunneledProdDb = databaseUrl.pathname === '/daibilet'
    && ['127.0.0.1', 'localhost'].includes(databaseUrl.hostname) && databaseUrl.port === '15433';
  if (!isTunneledProdDb && !isLocalProdDb) {
    throw new Error('Refusing a database other than the expected production daibilet tunnel or explicitly scoped local connection');
  }
  if (allowLocalProduction && requestedIds.length === 0) {
    throw new Error('--allow-local-production requires explicit --event-page-ids');
  }
  const { updateAdminEventPage, publishAdminEventPage } = await import(pathToFileURL(path.join(root, 'apps/backend/src/event-pages.js')).href);
  const { Pool } = createRequire(path.join(root, 'packages/db/package.json'))('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 8, application_name: 'daibilet-editorial-publish' });
  const db = {
    query: (text, params) => pool.query(text, params),
    transaction: async (callback) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await callback({ query: (text, params) => client.query(text, params) });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
  try {
    const identity = (await db.query(`SELECT current_database() AS database, now() AS checked_at, current_setting('transaction_read_only') AS read_only`)).rows[0];
    if (identity.database !== 'daibilet' || identity.read_only !== 'off') throw new Error('Production database identity check failed');
    const selectedPagesSql = requestedIds.length
      ? pagesSql.replace('WHERE page.content #>>', 'WHERE page.id = ANY($1::text[])\n    AND page.content #>>')
      : pagesSql;
    const result = await db.query(selectedPagesSql, requestedIds.length ? [requestedIds] : undefined);
    if (requestedIds.length && result.rows.length !== requestedIds.length) {
      throw new Error(`Selected EventPage set changed or is missing: expected ${requestedIds.length}, found ${result.rows.length}`);
    }
    const audits = result.rows.map(auditPage);
    const ready = audits.filter((item) => item.indexReady);
    const blocked = audits.filter((item) => !item.indexReady);
    let priorApply = null;
    if (apply && fs.existsSync(outputPath)) {
      try {
        const previous = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
        if (previous.database === 'daibilet' && previous.mode === 'apply' && Array.isArray(previous.applied)) priorApply = previous;
      } catch { /* ignore an invalid prior report */ }
    }
    const priorApplied = priorApply?.applied || [];
    const priorAppliedIds = new Set(priorApplied.map((item) => item.eventPageId));
    const combinedPages = new Map([...(priorApply?.pages || []), ...audits].map((item) => [item.eventPageId, item]));
    const report = {
      database: identity.database, checkedAt: identity.checked_at, mode: apply ? 'apply' : 'dry-run',
      selectedEventPageIds: requestedIds.length ? requestedIds : null,
      total: combinedPages.size, ready: ready.length + priorApplied.length, blocked: blocked.length,
      blockers: Object.fromEntries([...new Set(blocked.flatMap((item) => item.blockers))].map((reason) => [reason, blocked.filter((item) => item.blockers.includes(reason)).length])),
      pages: [...combinedPages.values()],
      applied: [...priorApplied],
    };
    if (apply) {
      if (!ready.length) throw new Error('No index-ready rewrites found; nothing applied');
      const freshSql = pagesSql.replace("AND page.status = 'DRAFT'\n  ORDER BY page.slug", "AND page.status = 'DRAFT' AND page.id = $1\n  ORDER BY page.slug");
      let nextIndex = 0;
      const failures = [];
      const concurrency = Math.max(1, Math.min(8, Number(process.env.DAIBILET_PUBLISH_CONCURRENCY || 8), ready.length));
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (nextIndex < ready.length) {
          const candidate = ready[nextIndex++];
          if (priorAppliedIds.has(candidate.eventPageId)) continue;
          try {
            await db.transaction(async ({ query }) => {
              await query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
              const fresh = await query(freshSql, [candidate.eventPageId]);
              const freshAudit = fresh.rows.map(auditPage)[0];
              if (!freshAudit?.indexReady || freshAudit.currentSourceHash !== candidate.currentSourceHash
                || JSON.stringify(freshAudit.sourceEventIds) !== JSON.stringify(candidate.sourceEventIds)) {
                throw new Error(`Live preflight changed before publication: ${candidate.slug}`);
              }
              const current = (await query('SELECT * FROM "EventPage" WHERE id = $1 FOR UPDATE', [candidate.eventPageId])).rows[0];
          if (!current || current.status !== 'DRAFT' || current.isIndexable !== false || current.publishedAt
            || current.slug !== candidate.slug || current.content?.activeEditorialText?.status !== 'ACTIVE_EDITORIAL_REWRITE') {
            throw new Error(`Page changed during publication: ${candidate.slug}`);
          }
          const canonicalPath = `/events/${current.slug}`;
              const txdb = { query, transaction: (callback) => callback({ query }) };
          const updated = await updateAdminEventPage(txdb, current.id, {
            slug: current.slug, title: current.title, summary: current.summary,
            heroImageUrl: current.heroImageUrl,
            seoH1: current.seoH1, seoTitle: current.seoTitle, seoDescription: current.seoDescription,
            canonicalPath, status: 'READY', isIndexable: true,
            changeNote: 'Публикация индексируемой редакционной EventPage; связи и маршрут сохранены',
          }, null, { skipReadback: true });
          if (!updated || updated.status !== 'READY' || updated.isIndexable !== true || updated.canonicalPath !== canonicalPath) {
            throw new Error(`Page failed to become indexable: ${candidate.slug}`);
          }
          const published = await publishAdminEventPage(txdb, current.id, null, { skipReadback: true });
          if (!published || !published.publishedAt || published.status !== 'READY') throw new Error(`Publish failed: ${candidate.slug}`);
          report.applied.push({ eventPageId: candidate.eventPageId, slug: candidate.slug, url: candidate.url, canonicalPath, sourceEventIds: candidate.sourceEventIds });
            });
          } catch (error) {
            failures.push({ eventPageId: candidate.eventPageId, slug: candidate.slug, error: error instanceof Error ? error.message : String(error) });
          }
        }
      }));
      report.failures = failures;
      report.appliedCount = report.applied.length;
      report.publishedAt = new Date().toISOString();
    }
    fs.mkdirSync(reportDir, { recursive: true });
    fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ mode: report.mode, database: report.database, checkedAt: report.checkedAt,
      total: report.total, ready: report.ready, blocked: report.blocked, blockers: report.blockers,
      appliedCount: report.appliedCount || 0, failedCount: report.failures?.length || 0, report: path.relative(root, outputPath) }, null, 2));
    if (report.failures?.length) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(`publish-active-editorial-rewrites ERROR: ${detail}${error?.position ? ` (SQL position ${error.position})` : ''}`);
  process.exitCode = 1;
});
