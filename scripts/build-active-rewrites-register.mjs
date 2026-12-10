#!/usr/bin/env node
/**
 * Build the canonical EventPage editorial registry and its derived rewrite queue.
 *
 * The DB remains the source of truth. This read-only export is one row per
 * EventPage; linked Event IDs are grouped in sourceEventIds. Full descriptions
 * are only emitted when an explicit --batch=N export is requested.
 *
 * Examples:
 *   node scripts/build-active-rewrites-register.mjs
 *   node scripts/build-active-rewrites-register.mjs --batch=30 --claim --agent=codex
 *   node scripts/build-active-rewrites-register.mjs --release-claim=<claimId>
 *
 * Set DAIBILET_EDITORIAL_DATA_DIR to a persistent runtime directory outside
 * the public Git checkout. Local default: data/ticketscloud/editorial/.
 */
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { editorialPlainText, editorialSourceHash } from '../apps/backend/src/editorial-text.js';
import { eventPageDraftEditorialRouteSql } from '../apps/backend/src/event-page-editorial-route-contract.js';
import { countDailyEditorialJobs } from './lib/editorial-daily-limit.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const editorialDir = path.resolve(process.env.DAIBILET_EDITORIAL_DATA_DIR || path.join(rootDir, 'data/ticketscloud/editorial'));
const dbRoot = process.env.DAIBILET_DB_ROOT || rootDir;
const { Pool } = createRequire(path.join(dbRoot, 'packages/db/package.json'))('pg');
const LOCK_TTL_MS = 30_000;
const CLAIM_TTL_MS = 48 * 60 * 60 * 1000;
const CLOSED_SESSION_STATES = [
  'widget_blocked', 'paused', 'suspended', 'stopped', 'cancelled', 'canceled',
  'draft', 'hidden', 'stand_by', 'closed', 'sales_closed', 'sale_closed', 'not_for_sale',
];

function argsFrom(argv) {
  const result = {};
  for (const raw of argv) {
    const [key, ...rest] = raw.replace(/^--/, '').split('=');
    result[key] = rest.length ? rest.join('=') : true;
  }
  return result;
}

function loadRootEnv() {
  const envPath = path.join(dbRoot, '.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/u)) {
    const text = line.trim();
    if (!text || text.startsWith('#')) continue;
    const at = text.indexOf('=');
    if (at < 1) continue;
    const key = text.slice(0, at).trim();
    const value = text.slice(at + 1).trim().replace(/^['"]|['"]$/gu, '');
    if (process.env[key] == null) process.env[key] = value;
  }
}

function iso(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function plainText(value) {
  return editorialPlainText(value);
}

function sha256(value) {
  return editorialSourceHash(value);
}

function extractRewriteText(content) {
  const sections = Array.isArray(content?.sections) ? content.sections : [];
  return sections
    .filter((section) => !/^(?:Практическая информация|Даты и билеты|Где и когда)$/iu.test(String(section?.title || '').trim()))
    .map((section) => plainText(section?.body || (Array.isArray(section?.items) ? section.items.join('\n') : '')))
    .filter(Boolean)
    .join('\n\n');
}

function csvCell(value) {
  const text = value == null ? '' : Array.isArray(value) ? value.join('; ') : String(value);
  return `"${text.replace(/"/gu, '""')}"`;
}

function unique(values) {
  return [...new Set(values.filter((value) => value != null && String(value).trim() !== ''))]
    .sort((a, b) => String(a).localeCompare(String(b), 'ru'));
}

function markerMetrics(marker) {
  return {
    uniquenessScore: marker?.uniquenessScore ?? marker?.metrics?.uniquenessScore ?? null,
    qualityScore: marker?.qualityScore ?? marker?.metrics?.qualityScore ?? null,
    model: marker?.model ?? marker?.editor ?? null,
    rulesVersion: marker?.rulesVersion ?? null,
    jobId: marker?.jobId ?? null,
    batchId: marker?.batch ?? null,
    authorPromptVersion: marker?.authorPromptVersion ?? null,
    editorPromptVersion: marker?.editorPromptVersion ?? marker?.promptVersion ?? null,
    attempts: marker?.attempts ?? null,
    rewrittenAt: iso(marker?.rewrittenAt ?? marker?.approvedAt ?? null),
  };
}

function selectRewriteSourceHash(marker, content) {
  return marker?.rewriteSourceHash
    ?? marker?.sourceHash
    ?? content?.sourceArchive?.rewriteSourceHash
    ?? content?.sourceArchive?.sourceHash
    ?? null;
}

function priorityFor({ isActive, nextSessionAt, newlyAddedSinceLatestSync }) {
  if (!isActive) return { priority: 'P3', priorityReason: 'NO_CURRENT_SALEABLE_SESSION' };
  if (newlyAddedSinceLatestSync) return { priority: 'P1', priorityReason: 'ADDED_IN_LATEST_SUCCESSFUL_SYNC' };
  if (!nextSessionAt) return { priority: 'P1', priorityReason: 'ACTIVE_OPEN_DATE_PRODUCT' };
  const daysUntil = (new Date(nextSessionAt).getTime() - Date.now()) / 86_400_000;
  if (daysUntil >= 7) return { priority: 'P1', priorityReason: 'ACTIVE_WITH_UPCOMING_RUNWAY' };
  return { priority: 'P2', priorityReason: 'ACTIVE_AND_SALEABLE_SOON' };
}

function statusFor({ marker, review, sourceHash, rewriteSourceHash, hasSource, eventCount }) {
  if (marker?.status !== 'ACTIVE_EDITORIAL_REWRITE' && review?.sourceHash === sourceHash) {
    if (review.status === 'NEEDS_REVIEW') return { rewriteStatus: 'NEEDS_REVIEW', sourceHashStatus: 'REVIEW_REQUIRED' };
    if (review.status === 'REJECTED') return { rewriteStatus: 'REJECTED', sourceHashStatus: 'REJECTED' };
    if (review.status === 'PENDING' && Number(review.attempts || 0) < 3) return { rewriteStatus: 'PENDING', sourceHashStatus: 'REVISION_REQUESTED' };
    if (review.status === 'PENDING') return { rewriteStatus: 'NEEDS_REVIEW', sourceHashStatus: 'ATTEMPT_LIMIT_REACHED' };
  }
  if (marker?.status !== 'ACTIVE_EDITORIAL_REWRITE') {
    if (!eventCount || !hasSource) return { rewriteStatus: 'BLOCKED', sourceHashStatus: 'NO_SOURCE' };
    return { rewriteStatus: 'PENDING', sourceHashStatus: 'NOT_REWRITTEN' };
  }
  if (!rewriteSourceHash) return { rewriteStatus: 'APPROVED', sourceHashStatus: 'LEGACY_UNVERIFIED' };
  if (rewriteSourceHash !== sourceHash) return { rewriteStatus: 'NEEDS_REVIEW', sourceHashStatus: 'SOURCE_CHANGED' };
  return { rewriteStatus: 'APPROVED', sourceHashStatus: 'MATCH' };
}

function mapRowsToProducts(rows, syncBySource, activeClaims) {
  const products = new Map();
  const batchSources = new Map();
  for (const row of rows) {
    let page = products.get(row.eventPageId);
    if (!page) {
      const marker = row.pageContent?.activeEditorialText ?? null;
      page = {
        eventPageId: row.eventPageId,
        slug: row.pageSlug,
        url: row.pageSlug ? `/events/${row.pageSlug}` : null,
        title: row.pageTitle,
        summary: row.pageSummary ?? null,
        pageStatus: row.pageStatus,
        isIndexable: row.isIndexable,
        publishedAt: iso(row.publishedAt),
        canonicalPath: row.canonicalPath ?? null,
        tourGroupId: row.tourGroupId ?? null,
        canonicalConflict: Boolean(row.canonicalConflict),
        hasCanonicalCandidateRoute: Boolean(row.hasCanonicalCandidateRoute),
        conflictingRouteOwner: Boolean(row.hasConflictingRouteOwner),
        noncanonicalCandidateRoute: Boolean(row.hasNoncanonicalCandidateRoute),
        currentRouteConflict: Boolean(row.currentRouteConflict),
        relatedActiveRewrite: Boolean(row.relatedActiveRewrite),
        mergeGroupConflict: Boolean(row.mergeGroupConflict),
        unresolvedDuplicate: Boolean(row.unresolvedDuplicate),
        pageUpdatedAt: iso(row.pageUpdatedAt),
        sourceEventIds: [],
        sourceVariantCount: 0,
        sourceEventCount: 0,
        city: [],
        category: [],
        productType: [],
        provider: [],
        eventCount: 0,
        activeSlots: 0,
        activeOffers: 0,
        openDateProducts: 0,
        nextSessionAt: null,
        newlyAddedSinceLatestSync: false,
        _sourceVariants: new Map(),
        _sources: [],
        _marker: marker,
        _content: row.pageContent,
      };
      products.set(row.eventPageId, page);
      for (const sourceRow of row.pageSourceDescriptions || []) {
        const clean = plainText(sourceRow.description);
        if (!clean) continue;
        const digest = sha256(clean);
        let source = page._sourceVariants.get(digest);
        if (!source) {
          source = { sourceHash: digest, text: sourceRow.description, plainText: clean, eventIds: [] };
          page._sourceVariants.set(digest, source);
        }
        source.eventIds.push(...(sourceRow.eventIds || []));
      }
    }

    page.mergeGroupConflict ||= Boolean(row.mergeGroupConflict);
    page.unresolvedDuplicate ||= Boolean(row.unresolvedDuplicate);
    if (!row.eventId) continue;
    page.sourceVariantCount = Math.max(page.sourceVariantCount, Number(row.sourceVariantCount || 0));
    page.sourceEventCount = Math.max(page.sourceEventCount, Number(row.sourceEventCount || 0));
    page.sourceEventIds.push(row.eventId);
    page.eventCount += 1;
    if (row.city) page.city.push(row.city);
    if (row.categoryTitle) page.category.push(row.categoryTitle);
    const productType = [row.eventKind, row.categoryTitle, row.subcategoryTitle].filter(Boolean).join(' / ');
    if (productType) page.productType.push(productType);
    for (const provider of row.providers ?? []) page.provider.push(provider);

    const availability = row.availability ?? {};
    page.activeSlots += Number(availability.activeSlots || 0);
    page.activeOffers += Number(availability.activeOffers || 0);
    if (availability.hasOpenDate) page.openDateProducts += 1;
    const next = iso(availability.nextSessionAt);
    if (next && (!page.nextSessionAt || next < page.nextSessionAt)) page.nextSessionAt = next;

    const sync = (row.providers ?? []).map((provider) => syncBySource.get(provider)).filter(Boolean);
    if (sync.some((item) => row.eventCreatedAt && new Date(row.eventCreatedAt) >= new Date(item.startedAt))) {
      page.newlyAddedSinceLatestSync = true;
    }
  }

  const entries = [...products.values()].map((page) => {
    page.sourceEventIds = unique(page.sourceEventIds);
    page.city = unique(page.city);
    page.category = unique(page.category);
    page.productType = unique(page.productType);
    page.provider = unique(page.provider);
    page._sources = [...page._sourceVariants.values()].map((source) => ({
      sourceHash: source.sourceHash,
      eventIds: unique(source.eventIds),
      text: source.text,
      plainText: source.plainText,
    })).sort((a, b) => a.sourceHash.localeCompare(b.sourceHash));
    const sourceHash = page._sources.length === 1
      ? page._sources[0].sourceHash
      : page._sources.length > 1
        ? sha256(page._sources.map((source) => source.sourceHash).sort().join('\n'))
        : null;
    const originalLength = page._sources.reduce((sum, source) => sum + source.plainText.length, 0);
    const rewriteText = extractRewriteText(page._content);
    const rewriteLength = rewriteText.length || null;
    const rewriteSourceHash = selectRewriteSourceHash(page._marker, page._content);
    const hasSource = page.sourceEventCount > 0;
    const isActive = page.activeSlots > 0 || page.openDateProducts > 0;
    const previousReview = page._content?.lastEditorialReview ?? null;
    const status = statusFor({ marker: page._marker, review: previousReview, sourceHash, rewriteSourceHash, hasSource, eventCount: page.eventCount });
    const claimed = activeClaims.has(page.eventPageId) && status.rewriteStatus === 'PENDING';
    if (claimed) status.rewriteStatus = 'IN_PROGRESS';
    const syncStatus = priorityFor({ isActive, nextSessionAt: page.nextSessionAt, newlyAddedSinceLatestSync: page.newlyAddedSinceLatestSync });
    const metrics = markerMetrics(page._marker);
    if (metrics.attempts == null && previousReview?.sourceHash === sourceHash) metrics.attempts = Number(previousReview.attempts || 0);
    const eligibilityBlockers = [];
    if (page.canonicalConflict || page.currentRouteConflict) eligibilityBlockers.push('NON_CANONICAL_PAGE');
    if (page.pageStatus !== 'DRAFT' || page.isIndexable !== false || page.publishedAt) eligibilityBlockers.push('NOT_DRAFT_NOINDEX');
    if (page.conflictingRouteOwner) eligibilityBlockers.push('CANONICAL_ROUTE_OWNED_BY_ANOTHER_EVENTPAGE');
    if (page.noncanonicalCandidateRoute) eligibilityBlockers.push('NONCANONICAL_CANDIDATE_ROUTE');
    if (!page.hasCanonicalCandidateRoute) eligibilityBlockers.push('DRAFT_CANONICAL_CANDIDATE_ROUTE_MISSING');
    if (page.mergeGroupConflict) eligibilityBlockers.push('UNRESOLVED_MERGE_GROUP');
    if (page.unresolvedDuplicate) eligibilityBlockers.push('UNRESOLVED_DUPLICATE_PRODUCT');
    if (page.relatedActiveRewrite) eligibilityBlockers.push('RELATED_EVENTPAGE_HAS_ACTIVE_REWRITE');
    if (page.sourceVariantCount > 1) eligibilityBlockers.push('CONFLICTING_EFFECTIVE_SOURCE_DESCRIPTIONS');
    if (!isActive) eligibilityBlockers.push('NO_ACTIVE_SALEABLE_PRODUCT');
    if (status.rewriteStatus !== 'PENDING' && status.rewriteStatus !== 'IN_PROGRESS') eligibilityBlockers.push(`REWRITE_STATUS_${status.rewriteStatus}`);
    if (claimed) eligibilityBlockers.push('ALREADY_CLAIMED');
    const eligibleForRewrite = eligibilityBlockers.length === 0;

    const entry = {
      eventPageId: page.eventPageId,
      sourceEventIds: page.sourceEventIds,
      slug: page.slug,
      url: page.url,
      title: page.title,
      city: page.city,
      category: page.category,
      productType: page.productType,
      provider: page.provider,
      pageStatus: page.pageStatus,
      isIndexable: Boolean(page.isIndexable),
      publishedAt: page.publishedAt,
      canonicalPath: page.canonicalPath,
      isActive,
      activeSlots: page.activeSlots,
      activeOffers: page.activeOffers,
      hasOpenDate: page.openDateProducts > 0,
      nextSessionAt: page.nextSessionAt,
      priority: syncStatus.priority,
      priorityReason: syncStatus.priorityReason,
      newlyAddedSinceLatestSync: page.newlyAddedSinceLatestSync,
      rewriteStatus: status.rewriteStatus,
      hasActiveRewriteMarker: page._marker?.status === 'ACTIVE_EDITORIAL_REWRITE',
      sourceHash,
      rewriteSourceHash,
      sourceHashStatus: status.sourceHashStatus,
      originalLength,
      rewriteLength,
      uniquenessScore: metrics.uniquenessScore,
      qualityScore: metrics.qualityScore,
      model: metrics.model,
      rulesVersion: metrics.rulesVersion,
      jobId: metrics.jobId,
      batchId: metrics.batchId,
      authorPromptVersion: metrics.authorPromptVersion,
      editorPromptVersion: metrics.editorPromptVersion,
      attempts: metrics.attempts,
      previousReview: previousReview?.sourceHash === sourceHash ? previousReview : null,
      rewrittenAt: metrics.rewrittenAt,
      sourceVariantCount: page.sourceVariantCount,
      tourGroupId: page.tourGroupId ?? null,
      eligibilityBlockers,
      eligibleForRewrite,
      pageUpdatedAt: page.pageUpdatedAt,
    };
    batchSources.set(page.eventPageId, page._sources);
    return entry;
  }).sort((a, b) => a.slug.localeCompare(b.slug) || a.eventPageId.localeCompare(b.eventPageId));
  return { entries, batchSources };
}

function toQueueCsv(entries) {
  const order = { P1: 0, P2: 1, P3: 2 };
  const queue = entries
    .filter((item) => item.rewriteStatus === 'IN_PROGRESS' || item.rewriteStatus === 'NEEDS_REVIEW' || item.rewriteStatus === 'REJECTED' || item.rewriteStatus === 'BLOCKED' || (item.isActive && item.rewriteStatus === 'PENDING'))
    .sort((a, b) => order[a.priority] - order[b.priority]
      || (a.nextSessionAt || '9999').localeCompare(b.nextSessionAt || '9999')
      || a.slug.localeCompare(b.slug));
  const columns = [
    'eventPageId', 'sourceEventIds', 'slug', 'url', 'title', 'city', 'category',
    'productType', 'provider', 'isActive', 'activeSlots', 'nextSessionAt',
    'priority', 'priorityReason', 'rewriteStatus', 'sourceHashStatus', 'sourceHash',
    'rewriteSourceHash', 'originalLength', 'rewriteLength', 'qualityScore',
    'uniquenessScore', 'model', 'rulesVersion', 'batchId', 'jobId',
    'authorPromptVersion', 'editorPromptVersion', 'attempts', 'rewrittenAt',
  ];
  return `${[columns.join(','), ...queue.map((item) => columns.map((key) => csvCell(item[key])).join(','))].join('\r\n')}\r\n`;
}

function atomicWrite(filePath, content) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, content);
  renameSync(temp, filePath);
}

function readClaims(filePath) {
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    const now = Date.now();
    return (Array.isArray(parsed.claims) ? parsed.claims : []).filter((claim) => new Date(claim.expiresAt).getTime() > now);
  } catch {
    throw new Error(`Cannot parse editorial claims file: ${filePath}`);
  }
}

function countDailyExports(directory, claims, now = new Date()) {
  const batchRoot = path.join(directory, 'batches');
  const manifests = [];
  if (existsSync(batchRoot)) {
    for (const entry of readdirSync(batchRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(batchRoot, entry.name, 'manifest.json');
      if (!existsSync(manifestPath)) continue;
      let manifest;
      try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); }
      catch { throw new Error(`Cannot count daily export from invalid manifest: ${manifestPath}`); }
      manifests.push(manifest);
    }
  }
  return countDailyEditorialJobs(manifests, claims, now.toISOString().slice(0, 10));
}

async function acquireLock(filePath) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const until = Date.now() + LOCK_TTL_MS;
  while (Date.now() < until) {
    try {
      const fd = openSync(filePath, 'wx');
      writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      return () => { try { closeSync(fd); } finally { try { unlinkSync(filePath); } catch {} } };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      await sleep(250);
    }
  }
  throw new Error(`Another editorial registry/batch process holds the lock: ${filePath}`);
}

function getProductQueries() {
  const draftRouteContract = eventPageDraftEditorialRouteSql('p');
  return {
    pages: `
      WITH page_source_stats AS (
        SELECT link."eventPageId", COUNT(DISTINCT NULLIF(BTRIM(COALESCE(NULLIF(BTRIM(ov.description), ''), event.description)), ''))::int AS variants,
          COUNT(*) FILTER (WHERE NULLIF(BTRIM(COALESCE(NULLIF(BTRIM(ov.description), ''), event.description)), '') IS NOT NULL)::int AS source_events
        FROM "EventPageEvent" link JOIN "Event" event ON event.id = link."eventId"
        LEFT JOIN "EventOverride" ov ON ov."eventId" = event.id
        GROUP BY link."eventPageId"
      ), active_source_variants AS (
        SELECT link."eventPageId", COALESCE(NULLIF(BTRIM(override.description), ''), event.description) AS description,
          jsonb_agg(event.id ORDER BY event.id) AS "eventIds"
        FROM "EventPageEvent" link JOIN "EventPage" owner ON owner.id = link."eventPageId"
        JOIN "Event" event ON event.id = link."eventId"
        LEFT JOIN "EventOverride" override ON override."eventId" = event.id
        WHERE (
            owner.content #>> '{activeEditorialText,status}' = 'ACTIVE_EDITORIAL_REWRITE'
            OR owner.content->'lastEditorialReview' IS NOT NULL
          )
          AND NULLIF(BTRIM(COALESCE(NULLIF(BTRIM(override.description), ''), event.description)), '') IS NOT NULL
        GROUP BY link."eventPageId", COALESCE(NULLIF(BTRIM(override.description), ''), event.description)
      ), active_sources AS (
        SELECT "eventPageId", jsonb_agg(jsonb_build_object('description', description, 'eventIds', "eventIds") ORDER BY description) AS sources
        FROM active_source_variants GROUP BY "eventPageId"
      ), duplicate_keys AS (
        SELECT lower(regexp_replace(btrim(event.title), '\\s+', ' ', 'g')) AS title_key,
          event."primaryCityId" AS city_id, event."venueId" AS venue_id
        FROM "EventPageEvent" link JOIN "EventPage" owner ON owner.id = link."eventPageId"
        JOIN "Event" event ON event.id = link."eventId"
        GROUP BY lower(regexp_replace(btrim(event.title), '\\s+', ' ', 'g')), event."primaryCityId", event."venueId"
        HAVING COUNT(DISTINCT COALESCE(owner."tourGroupId", owner.id)) > 1
      )
      , page_meta AS (
        SELECT p.id AS "eventPageId", p.slug AS "pageSlug", p.title AS "pageTitle", p.summary AS "pageSummary",
          p.status AS "pageStatus", p."isIndexable", p."publishedAt", p."canonicalPath",
          jsonb_build_object('activeEditorialText', p.content->'activeEditorialText', 'lastEditorialReview', p.content->'lastEditorialReview', 'sections', p.content->'sections') AS "pageContent",
          active_sources.sources AS "pageSourceDescriptions",
          COALESCE(page_source_stats.variants, 0) AS "sourceVariantCount",
          COALESCE(page_source_stats.source_events, 0) AS "sourceEventCount",
          p."updatedAt" AS "pageUpdatedAt", p."tourGroupId",
          (p."canonicalPath" IS NOT NULL AND p."canonicalPath" <> '/events/' || p.slug) AS "canonicalConflict",
          (${draftRouteContract.hasCanonicalCandidateRoute}) AS "hasCanonicalCandidateRoute",
          (${draftRouteContract.hasConflictingRouteOwner}) AS "hasConflictingRouteOwner",
          (${draftRouteContract.hasNoncanonicalCandidateRoute}) AS "hasNoncanonicalCandidateRoute",
          EXISTS (SELECT 1 FROM "EventPageRoute" bad_route WHERE bad_route."eventPageId" = p.id
            AND bad_route.kind = 'CURRENT' AND bad_route.path <> '/events/' || p.slug) AS "currentRouteConflict",
          EXISTS (SELECT 1 FROM "EventPage" sibling WHERE p."tourGroupId" IS NOT NULL
            AND sibling."tourGroupId" = p."tourGroupId" AND sibling.id <> p.id
            AND sibling.content #>> '{activeEditorialText,status}' = 'ACTIVE_EDITORIAL_REWRITE') AS "relatedActiveRewrite"
        FROM "EventPage" p
        LEFT JOIN page_source_stats ON page_source_stats."eventPageId" = p.id
        LEFT JOIN active_sources ON active_sources."eventPageId" = p.id
      ), page_event_data AS (
        SELECT pe."eventPageId", jsonb_build_object(
          'eventId', e.id, 'eventKind', e.kind, 'eventCreatedAt', e."createdAt",
          'city', city.title, 'categoryTitle', category.title, 'subcategoryTitle', subcategory.title,
          'providers', COALESCE(suppliers.providers, '[]'::jsonb),
          'availability', COALESCE(availability.summary, '{}'::jsonb),
          'mergeGroupConflict', EXISTS (SELECT 1 FROM "EventPageEvent" other_link
            JOIN "EventOverride" other_override ON other_override."eventId" = other_link."eventId"
            WHERE other_link."eventPageId" <> pe."eventPageId" AND ov."mergeGroupKey" IS NOT NULL
              AND other_override."mergeGroupKey" = ov."mergeGroupKey"),
          'unresolvedDuplicate', duplicate_keys.title_key IS NOT NULL
        ) AS event_row
        FROM "EventPageEvent" pe JOIN "Event" e ON e.id = pe."eventId"
        LEFT JOIN "EventOverride" ov ON ov."eventId" = e.id
        LEFT JOIN "City" city ON city.id = e."primaryCityId"
        LEFT JOIN "Category" category ON category.id = e."categoryId"
        LEFT JOIN "Subcategory" subcategory ON subcategory.id = e."primarySubcategoryId"
        LEFT JOIN duplicate_keys ON duplicate_keys.title_key = lower(regexp_replace(btrim(e.title), '\\s+', ' ', 'g'))
          AND duplicate_keys.city_id IS NOT DISTINCT FROM e."primaryCityId"
          AND duplicate_keys.venue_id IS NOT DISTINCT FROM e."venueId"
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(DISTINCT src.code::text ORDER BY src.code::text) AS providers
          FROM "EventSourceLink" esl JOIN "Source" src ON src.id = esl."sourceId" WHERE esl."eventId" = e.id
        ) suppliers ON true
        LEFT JOIN LATERAL (
          SELECT jsonb_build_object(
            'activeSlots', COUNT(s.id)::int,
            'nextSessionAt', MIN(s."startsAt"),
            'activeOffers', (SELECT COUNT(*)::int FROM "EventOffer" o WHERE o."eventId" = e.id AND o.active IS TRUE),
            'hasOpenDate', (e."openDateValidFrom" IS NOT NULL OR e."openDateValidTo" IS NOT NULL OR COALESCE(e."openDateValidDays", 0) > 0)
              AND (e."openDateValidFrom" IS NULL OR e."openDateValidFrom" <= now()) AND (e."openDateValidTo" IS NULL OR e."openDateValidTo" >= now())
              AND e.status NOT IN ('DRAFT', 'HIDDEN') AND LOWER(COALESCE(e."sourceStatus", '')) <> ALL($1::text[])
              AND EXISTS (SELECT 1 FROM "EventOffer" o WHERE o."eventId" = e.id AND o.active IS TRUE)
          ) AS summary FROM "EventSession" s WHERE s."eventId" = e.id
            AND s."startsAt" >= now() AND s."isActive" IS NOT FALSE AND s."cancelledAt" IS NULL AND s."archivedAt" IS NULL
            AND LOWER(COALESCE(s."sourceStatus", '')) <> ALL($1::text[])
            AND e.status NOT IN ('DRAFT', 'HIDDEN') AND LOWER(COALESCE(e."sourceStatus", '')) <> ALL($1::text[])
            AND EXISTS (SELECT 1 FROM "EventOffer" o WHERE o."eventId" = e.id AND o.active IS TRUE)
        ) availability ON true
      ), page_event_rows AS (
        SELECT "eventPageId", jsonb_agg(event_row) AS rows FROM page_event_data GROUP BY "eventPageId"
      )
      SELECT page_meta.*, COALESCE(page_event_rows.rows, '[]'::jsonb) AS "eventRows"
      FROM page_meta LEFT JOIN page_event_rows ON page_event_rows."eventPageId" = page_meta."eventPageId"
      ORDER BY page_meta."pageSlug"
    `,
    syncs: `
      SELECT DISTINCT ON (src.code::text) src.code::text AS code, run."startedAt", run."finishedAt", run.mode
      FROM "SourceSyncRun" run JOIN "Source" src ON src.id = run."sourceId"
      WHERE run.status = 'SUCCESS' AND LOWER(run.mode) NOT LIKE '%order%'
      ORDER BY src.code::text, COALESCE(run."finishedAt", run."startedAt") DESC
    `,
    unlinked: `
      SELECT
        COUNT(*)::int AS count,
        COUNT(*) FILTER (WHERE e.status NOT IN ('DRAFT', 'HIDDEN')
          AND LOWER(COALESCE(e."sourceStatus", '')) <> ALL($1::text[])
          AND EXISTS (SELECT 1 FROM "EventOffer" o WHERE o."eventId" = e.id AND o.active IS TRUE)
          AND (EXISTS (SELECT 1 FROM "EventSession" s WHERE s."eventId" = e.id
            AND s."startsAt" >= now() AND s."isActive" IS NOT FALSE AND s."cancelledAt" IS NULL
            AND s."archivedAt" IS NULL AND LOWER(COALESCE(s."sourceStatus", '')) <> ALL($1::text[]))
            OR ((e."openDateValidFrom" IS NOT NULL OR e."openDateValidTo" IS NOT NULL OR COALESCE(e."openDateValidDays", 0) > 0)
              AND (e."openDateValidFrom" IS NULL OR e."openDateValidFrom" <= now())
              AND (e."openDateValidTo" IS NULL OR e."openDateValidTo" >= now()))))::int AS "activeCount"
      FROM "Event" e LEFT JOIN "EventPageEvent" pe ON pe."eventId" = e.id WHERE pe.id IS NULL
    `,
  };
}

async function readProductionSnapshot(extraRead = null) {
  loadRootEnv();
  const databaseUrl = process.env.EVENT_MAP_DATABASE_URL || process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('EVENT_MAP_DATABASE_URL or DATABASE_URL must be set');
  const pool = new Pool({ connectionString: databaseUrl, max: 1, application_name: 'daibilet-editorial-register-readonly' });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const identity = (await client.query(`SELECT current_database() AS database, now() AS checked_at,
      current_setting('transaction_read_only') AS read_only, current_setting('server_version') AS server_version`)).rows[0];
    if (identity.database !== 'daibilet' || identity.read_only !== 'on') throw new Error('Read-only production identity check failed');
    await client.query("SET LOCAL statement_timeout = '25000ms'");
    const queries = getProductQueries();
    const timings = [];
    let started = performance.now();
    const pageRows = await client.query(queries.pages, [CLOSED_SESSION_STATES]);
    timings.push({ name: 'pages', roundTrips: 1, rows: pageRows.rowCount, linkedEvents: pageRows.rows.reduce((sum, page) => sum + (page.eventRows?.length || 0), 0), clientElapsedMs: Math.round((performance.now() - started) * 100) / 100 });
    const flattenedPageRows = pageRows.rows.flatMap((page) => {
      const events = Array.isArray(page.eventRows) && page.eventRows.length ? page.eventRows : [null];
      return events.map((event, index) => ({ ...page, ...(event || {}),
        pageContent: index === 0 ? page.pageContent : null,
        pageSourceDescriptions: index === 0 ? page.pageSourceDescriptions : null,
      }));
    });
    started = performance.now();
    const syncRows = await client.query(queries.syncs);
    timings.push({ name: 'syncs', roundTrips: 1, rows: syncRows.rowCount, clientElapsedMs: Math.round((performance.now() - started) * 100) / 100 });
    started = performance.now();
    const unlinkedResult = await client.query(queries.unlinked, [CLOSED_SESSION_STATES]);
    timings.push({ name: 'unlinked', roundTrips: 1, rows: unlinkedResult.rowCount, clientElapsedMs: Math.round((performance.now() - started) * 100) / 100 });
    const additional = extraRead ? await extraRead({ client, pageRows: flattenedPageRows, syncRows: syncRows.rows, timings }) : null;
    await client.query('COMMIT');
    return {
      identity: { database: identity.database, checkedAt: iso(identity.checked_at), serverVersion: identity.server_version, readOnly: identity.read_only },
      pageRows: flattenedPageRows,
      syncRows: syncRows.rows,
      timings,
      additional,
      unlinkedEventCount: Number(unlinkedResult.rows[0]?.count || 0),
      activeUnlinkedEventCount: Number(unlinkedResult.rows[0]?.activeCount || 0),
    };
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client?.release();
    await pool.end();
  }
}

function syncMap(rows) {
  return new Map(rows.map((row) => [row.code, { startedAt: iso(row.startedAt), finishedAt: iso(row.finishedAt), mode: row.mode }]));
}

function selectBatchCandidates(entries, limit) {
  return entries.filter((entry) => entry.eligibleForRewrite)
    .sort((a, b) => (a.priority === 'P1' ? 0 : a.priority === 'P2' ? 1 : 2) - (b.priority === 'P1' ? 0 : b.priority === 'P2' ? 1 : 2)
      || (a.nextSessionAt || '9999').localeCompare(b.nextSessionAt || '9999')
      || a.slug.localeCompare(b.slug) || a.eventPageId.localeCompare(b.eventPageId))
    .slice(0, limit);
}

async function readBatchSources(client, candidates, timings) {
  if (!candidates.length) return [];
  const started = performance.now();
  const result = await client.query(`
    SELECT link."eventPageId", event.id AS "eventId",
      COALESCE(NULLIF(BTRIM(override.description), ''), event.description) AS description,
      jsonb_build_object(
        'eventId', event.id, 'title', event.title, 'eventKind', event.kind, 'city', city.title,
        'category', category.title, 'ageLimit', event."ageLimit",
        'venue', CASE WHEN venue.id IS NULL THEN NULL ELSE jsonb_build_object(
          'name', venue.title, 'address', venue.address) END,
        'openDate', CASE WHEN event."openDateValidFrom" IS NOT NULL OR event."openDateValidTo" IS NOT NULL
          OR COALESCE(event."openDateValidDays", 0) > 0 THEN jsonb_build_object(
            'validFrom', event."openDateValidFrom", 'validTo', event."openDateValidTo", 'validDays', event."openDateValidDays") END,
        'scheduledDurationsMinutes', COALESCE((
          SELECT jsonb_agg(duration.minutes ORDER BY duration.minutes) FROM (
            SELECT DISTINCT ROUND(EXTRACT(EPOCH FROM (session."endsAt" - session."startsAt")) / 60)::int AS minutes
            FROM "EventSession" session WHERE session."eventId" = event.id
              AND session."startsAt" >= now() AND session."endsAt" > session."startsAt"
              AND session."isActive" IS NOT FALSE AND session."cancelledAt" IS NULL AND session."archivedAt" IS NULL
              AND LOWER(COALESCE(session."sourceStatus", '')) <> ALL($2::text[])
          ) duration
        ), '[]'::jsonb),
        'verifiedDeparturePlaces', COALESCE((
          SELECT jsonb_agg(place.item ORDER BY place.title) FROM (
            SELECT DISTINCT departure.id, departure.title,
              jsonb_build_object('name', departure.title, 'address', departure.address) AS item
            FROM "EventSession" session JOIN "TripDeparture" trip ON trip."sessionId" = session.id AND trip.verified IS TRUE
            JOIN "Venue" departure ON departure.id = trip."departurePlaceId"
            WHERE session."eventId" = event.id AND session."startsAt" >= now()
              AND session."isActive" IS NOT FALSE AND session."cancelledAt" IS NULL AND session."archivedAt" IS NULL
              AND LOWER(COALESCE(session."sourceStatus", '')) <> ALL($2::text[])
          ) place
        ), '[]'::jsonb),
        'sourceReferences', COALESCE((
          SELECT jsonb_agg(jsonb_build_object('sourceCode', source.code, 'externalId', source_link."externalId",
            'metaExternalId', source_link."metaExternalId", 'sourceUrl', source_link."sourceUrl")
            ORDER BY source.code, source_link."externalId")
          FROM "EventSourceLink" source_link JOIN "Source" source ON source.id = source_link."sourceId"
          WHERE source_link."eventId" = event.id
        ), '[]'::jsonb)
      ) AS facts
    FROM "EventPageEvent" link JOIN "Event" event ON event.id = link."eventId"
    LEFT JOIN "EventOverride" override ON override."eventId" = event.id
    LEFT JOIN "City" city ON city.id = event."primaryCityId"
    LEFT JOIN "Category" category ON category.id = event."categoryId"
    LEFT JOIN "Venue" venue ON venue.id = event."venueId"
    WHERE link."eventPageId" = ANY($1::text[])
    ORDER BY link."eventPageId", link.position, event.id
  `, [candidates.map((entry) => entry.eventPageId), CLOSED_SESSION_STATES]);
  const byPage = new Map();
  for (const row of result.rows) {
    let pageData = byPage.get(row.eventPageId);
    if (!pageData) { pageData = { sources: new Map(), products: new Map() }; byPage.set(row.eventPageId, pageData); }
    pageData.products.set(row.eventId, row.facts);
    const clean = plainText(row.description);
    if (!clean) continue;
    const sourceHash = sha256(clean);
    let source = pageData.sources.get(sourceHash);
    if (!source) { source = { sourceHash, text: row.description, plainText: clean, eventIds: [] }; pageData.sources.set(sourceHash, source); }
    source.eventIds.push(row.eventId);
  }
  timings.push({ name: 'batchSources', roundTrips: 1, rows: result.rowCount,
    clientElapsedMs: Math.round((performance.now() - started) * 100) / 100 });
  return candidates.map((entry) => {
    const data = byPage.get(entry.eventPageId) || { sources: new Map(), products: new Map() };
    const variants = [...data.sources.values()];
    if (!variants.length || variants.length > 1) throw new Error(`Source missing or conflicting for selected candidate ${entry.slug}`);
    return {
      eventPageId: entry.eventPageId,
      variants: variants.map((variant) => ({ ...variant, eventIds: unique(variant.eventIds) })),
      facts: { products: [...data.products.values()] },
    };
  });
}

async function readDirectBatch(databaseUrl, limit, claimedPageIds, { explain = false } = {}) {
  const pool = new Pool({ connectionString: databaseUrl, max: 1, application_name: 'daibilet-editorial-batch-select-readonly' });
  const client = await pool.connect();
  const timings = [];
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const identity = (await client.query(`SELECT current_database() AS database, now() AS checked_at,
      current_setting('transaction_read_only') AS read_only, current_setting('server_version') AS server_version`)).rows[0];
    if (identity.database !== 'daibilet' || identity.read_only !== 'on') throw new Error('Read-only production identity check failed');
    await client.query("SET LOCAL statement_timeout = '25000ms'");
    const started = performance.now();
    let selected;
    const selectionSql = `
      WITH page_source_stats AS (
        SELECT link."eventPageId", COUNT(DISTINCT NULLIF(BTRIM(COALESCE(NULLIF(BTRIM(override.description), ''), event.description)), ''))::int AS variants,
          COUNT(*) FILTER (WHERE NULLIF(BTRIM(COALESCE(NULLIF(BTRIM(override.description), ''), event.description)), '') IS NOT NULL)::int AS source_events
        FROM "EventPageEvent" link JOIN "Event" event ON event.id=link."eventId"
        LEFT JOIN "EventOverride" override ON override."eventId"=event.id GROUP BY link."eventPageId"
      ), duplicate_keys AS (
        SELECT lower(regexp_replace(btrim(event.title), '\\s+', ' ', 'g')) AS title_key, event."primaryCityId" AS city_id, event."venueId" AS venue_id
        FROM "EventPageEvent" link JOIN "EventPage" owner ON owner.id=link."eventPageId" JOIN "Event" event ON event.id=link."eventId"
        GROUP BY lower(regexp_replace(btrim(event.title), '\\s+', ' ', 'g')), event."primaryCityId", event."venueId"
        HAVING COUNT(DISTINCT COALESCE(owner."tourGroupId", owner.id))>1
      ), latest_sync AS (
        SELECT DISTINCT ON (source.code::text) source.code::text AS code, run."startedAt"
        FROM "SourceSyncRun" run JOIN "Source" source ON source.id=run."sourceId"
        WHERE run.status='SUCCESS' AND lower(run.mode) NOT LIKE '%order%'
        ORDER BY source.code::text, COALESCE(run."finishedAt",run."startedAt") DESC
      ), active_offers AS (
        SELECT "eventId", count(*)::int AS count FROM "EventOffer" WHERE active IS TRUE GROUP BY "eventId"
      ), event_availability AS (
        SELECT event.id AS "eventId", COALESCE(offers.count,0) AS "activeOffers",
          count(session.id) FILTER (WHERE session."startsAt">=now() AND session."isActive" IS NOT FALSE
            AND session."cancelledAt" IS NULL AND session."archivedAt" IS NULL
            AND lower(coalesce(session."sourceStatus",''))<>ALL($2::text[]))::int AS "activeSlots",
          min(session."startsAt") FILTER (WHERE session."startsAt">=now() AND session."isActive" IS NOT FALSE
            AND session."cancelledAt" IS NULL AND session."archivedAt" IS NULL
            AND lower(coalesce(session."sourceStatus",''))<>ALL($2::text[])) AS "nextSessionAt",
          ((event."openDateValidFrom" IS NOT NULL OR event."openDateValidTo" IS NOT NULL OR coalesce(event."openDateValidDays",0)>0)
            AND (event."openDateValidFrom" IS NULL OR event."openDateValidFrom"<=now())
            AND (event."openDateValidTo" IS NULL OR event."openDateValidTo">=now())) AS "openDate"
        FROM "Event" event LEFT JOIN active_offers offers ON offers."eventId"=event.id
        LEFT JOIN "EventSession" session ON session."eventId"=event.id
        WHERE event.status NOT IN ('DRAFT','HIDDEN') AND lower(coalesce(event."sourceStatus",''))<>ALL($2::text[])
          AND COALESCE(offers.count,0)>0
        GROUP BY event.id,offers.count
        HAVING count(session.id) FILTER (WHERE session."startsAt">=now() AND session."isActive" IS NOT FALSE
          AND session."cancelledAt" IS NULL AND session."archivedAt" IS NULL
          AND lower(coalesce(session."sourceStatus",''))<>ALL($2::text[]))>0
          OR ((event."openDateValidFrom" IS NOT NULL OR event."openDateValidTo" IS NOT NULL OR coalesce(event."openDateValidDays",0)>0)
            AND (event."openDateValidFrom" IS NULL OR event."openDateValidFrom"<=now())
            AND (event."openDateValidTo" IS NULL OR event."openDateValidTo">=now()))
      ), eligible_products AS (
        SELECT page.id AS "eventPageId", page.slug, page.title, page.summary, page.status AS "pageStatus",
          page."isIndexable", page."publishedAt", page."canonicalPath", page."updatedAt" AS "pageUpdatedAt", page."tourGroupId",
          array_agg(DISTINCT event.id ORDER BY event.id) AS "sourceEventIds",
          array_agg(DISTINCT city.title ORDER BY city.title) FILTER (WHERE city.title IS NOT NULL) AS city,
          array_agg(DISTINCT category.title ORDER BY category.title) FILTER (WHERE category.title IS NOT NULL) AS category,
          array_agg(DISTINCT src.code::text ORDER BY src.code::text) FILTER (WHERE src.code IS NOT NULL) AS provider,
          array_agg(DISTINCT concat_ws(' / ',event.kind,category.title,subcategory.title)) FILTER (WHERE category.title IS NOT NULL OR event.kind IS NOT NULL) AS "productType",
          sum(availability."activeSlots")::int AS "activeSlots", sum(availability."activeOffers")::int AS "activeOffers",
          bool_or(availability."openDate") AS "hasOpenDate", min(availability."nextSessionAt") AS "nextSessionAt",
          bool_or(event."createdAt" >= sync."startedAt") AS "newlyAddedSinceLatestSync",
          coalesce(pss.variants,0)::int AS "sourceVariantCount"
        FROM "EventPage" page JOIN "EventPageEvent" link ON link."eventPageId"=page.id
        JOIN "Event" event ON event.id=link."eventId" JOIN event_availability availability ON availability."eventId"=event.id
        LEFT JOIN "EventOverride" override ON override."eventId"=event.id
        LEFT JOIN "City" city ON city.id=event."primaryCityId"
        LEFT JOIN "Category" category ON category.id=event."categoryId"
        LEFT JOIN "Subcategory" subcategory ON subcategory.id=event."primarySubcategoryId"
        LEFT JOIN "EventSourceLink" source_link ON source_link."eventId"=event.id
        LEFT JOIN "Source" src ON src.id=source_link."sourceId"
        LEFT JOIN latest_sync sync ON sync.code=src.code::text
        LEFT JOIN page_source_stats pss ON pss."eventPageId"=page.id
        WHERE page.content #>> '{activeEditorialText,status}' IS DISTINCT FROM 'ACTIVE_EDITORIAL_REWRITE'
          AND (page."canonicalPath" IS NULL OR page."canonicalPath"='/events/'||page.slug)
          AND NOT (page.id=ANY($1::text[]))
          AND NOT EXISTS (SELECT 1 FROM "EventPageRoute" bad_route WHERE bad_route."eventPageId"=page.id
            AND bad_route.kind='CURRENT' AND bad_route.path<>'/events/'||page.slug)
          AND NOT EXISTS (SELECT 1 FROM "EventPage" sibling WHERE page."tourGroupId" IS NOT NULL
            AND sibling."tourGroupId"=page."tourGroupId" AND sibling.id<>page.id
            AND sibling.content #>> '{activeEditorialText,status}'='ACTIVE_EDITORIAL_REWRITE')
          AND NOT EXISTS (SELECT 1 FROM "EventPageEvent" own_link JOIN "EventOverride" own_override ON own_override."eventId"=own_link."eventId"
            JOIN "EventPageEvent" other_link ON other_link."eventPageId"<>page.id JOIN "EventOverride" other_override ON other_override."eventId"=other_link."eventId"
            WHERE own_link."eventPageId"=page.id AND own_override."mergeGroupKey" IS NOT NULL
              AND own_override."mergeGroupKey"=other_override."mergeGroupKey")
          AND NOT EXISTS (SELECT 1 FROM "EventPageEvent" own_link JOIN "Event" own_event ON own_event.id=own_link."eventId"
            JOIN duplicate_keys dk ON dk.title_key=lower(regexp_replace(btrim(own_event.title),'\\s+',' ','g'))
              AND dk.city_id IS NOT DISTINCT FROM own_event."primaryCityId" AND dk.venue_id IS NOT DISTINCT FROM own_event."venueId"
            WHERE own_link."eventPageId"=page.id)
          AND COALESCE(pss.source_events,0)>0 AND COALESCE(pss.variants,0)<=1
          AND NULLIF(BTRIM(COALESCE(NULLIF(BTRIM(override.description),''),event.description)),'') IS NOT NULL
        GROUP BY page.id,pss.variants
      )
      SELECT eligible_products.*, count(*) OVER()::int AS "eligibleCandidateCount",
        CASE WHEN "newlyAddedSinceLatestSync" OR "hasOpenDate" OR "nextSessionAt">=now()+interval '7 days' THEN 'P1' ELSE 'P2' END AS priority,
        CASE WHEN "newlyAddedSinceLatestSync" THEN 'ADDED_IN_LATEST_SUCCESSFUL_SYNC'
          WHEN "hasOpenDate" THEN 'ACTIVE_OPEN_DATE_PRODUCT'
          WHEN "nextSessionAt">=now()+interval '7 days' THEN 'ACTIVE_WITH_UPCOMING_RUNWAY' ELSE 'ACTIVE_AND_SALEABLE_SOON' END AS "priorityReason"
      FROM eligible_products
      ORDER BY CASE WHEN "newlyAddedSinceLatestSync" OR "hasOpenDate" OR "nextSessionAt">=now()+interval '7 days' THEN 0 ELSE 1 END,
        "nextSessionAt" ASC NULLS LAST, slug
      LIMIT $3::int
    `;
    let plan = null;
    if (explain) {
      const explainStarted = performance.now();
      const explained = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${selectionSql}`, [claimedPageIds, CLOSED_SESSION_STATES, limit]);
      const queryPlan = explained.rows[0]['QUERY PLAN'][0];
      const nodes = [];
      const visit = (node) => {
        nodes.push({ nodeType: node['Node Type'], relation: node['Relation Name'] ?? null, index: node['Index Name'] ?? null,
          actualRows: node['Actual Rows'] ?? null, loops: node['Actual Loops'] ?? null, actualMs: node['Actual Total Time'] ?? null,
          sharedReadBlocks: node['Shared Read Blocks'] ?? null });
        for (const child of node.Plans ?? []) visit(child);
      };
      visit(queryPlan.Plan);
      plan = { planningMs: queryPlan['Planning Time'], executionMs: queryPlan['Execution Time'], rootRows: queryPlan.Plan['Actual Rows'],
        sharedReadBlocks: queryPlan.Plan['Shared Read Blocks'], usedIndexes: [...new Set(nodes.map((node) => node.index).filter(Boolean))],
        slowNodes: nodes.filter((node) => (node.actualMs || 0) >= 250).sort((a, b) => b.actualMs - a.actualMs).slice(0, 12),
        clientElapsedMs: Math.round((performance.now() - explainStarted) * 100) / 100 };
    }
    try { selected = await client.query(selectionSql, [claimedPageIds, CLOSED_SESSION_STATES, limit]); }
    catch (error) {
      const position = Number(error.position || 0);
      throw new Error(`Direct batch SQL failed near: ${selectionSql.slice(Math.max(0, position - 100), position + 140)} (${error.message})`);
    }
    timings.push({ name: 'candidateSelection', roundTrips: 1, rows: selected.rowCount, candidatePool: Number(selected.rows[0]?.eligibleCandidateCount || 0),
      clientElapsedMs: Math.round((performance.now() - started) * 100) / 100 });
    const candidates = selected.rows.map((row) => ({
      eventPageId: row.eventPageId, sourceEventIds: row.sourceEventIds, slug: row.slug, url: `/events/${row.slug}`,
      title: row.title, summary: row.summary ?? null, city: row.city ?? [], category: row.category ?? [],
      productType: row.productType ?? [], provider: row.provider ?? [], pageStatus: row.pageStatus,
      isIndexable: Boolean(row.isIndexable), publishedAt: iso(row.publishedAt), canonicalPath: row.canonicalPath ?? null,
      isActive: true, activeSlots: Number(row.activeSlots || 0), activeOffers: Number(row.activeOffers || 0),
      hasOpenDate: Boolean(row.hasOpenDate), nextSessionAt: iso(row.nextSessionAt), priority: row.priority,
      priorityReason: row.priorityReason, newlyAddedSinceLatestSync: Boolean(row.newlyAddedSinceLatestSync),
      rewriteStatus: 'PENDING', sourceHashStatus: 'NOT_REWRITTEN', sourceVariantCount: Number(row.sourceVariantCount || 0),
      pageUpdatedAt: iso(row.pageUpdatedAt),
    }));
    const sources = await readBatchSources(client, candidates, timings);
    const sourcesByPage = new Map(sources.map((item) => [item.eventPageId, item.variants]));
    for (const candidate of candidates) {
      const variants = sourcesByPage.get(candidate.eventPageId) || [];
      candidate.sourceHash = variants.length === 1 ? variants[0].sourceHash : null;
      candidate.sourceVariantCount = variants.length;
      candidate.originalLength = variants.reduce((sum, source) => sum + source.plainText.length, 0);
      candidate.rewriteLength = null;
      candidate.sourceDescriptions = variants;
    }
    await client.query('COMMIT');
    return { identity: { database: identity.database, checkedAt: iso(identity.checked_at), serverVersion: identity.server_version, readOnly: identity.read_only },
      candidates, candidatePool: Number(selected.rows[0]?.eligibleCandidateCount || 0), timings, plan };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

async function main() {
  const args = argsFrom(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node scripts/build-active-rewrites-register.mjs [--claim [--batch=N] [--daily-limit=N] --agent=codex] [--profile-batch=N] [--release-claim=ID]');
    return;
  }
  if (args['profile-batch']) {
    const n = Number(args['profile-batch']);
    if (!Number.isInteger(n) || n < 1 || n > 200) throw new Error('--profile-batch must be an integer from 1 to 200');
    loadRootEnv();
    const databaseUrl = process.env.EVENT_MAP_DATABASE_URL || process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error('EVENT_MAP_DATABASE_URL or DATABASE_URL must be set');
    const claimsPath = path.join(editorialDir, 'work', 'rewrite-claims.json');
    const claims = readClaims(claimsPath);
    const claimedPageIds = new Set(claims.flatMap((claim) => claim.eventPageIds));
    const started = performance.now();
    const result = await readDirectBatch(databaseUrl, n, [...claimedPageIds], { explain: true });
    console.log(JSON.stringify({ ok: true, profileOnly: true, count: result.candidates.length,
      candidatePool: result.candidatePool, timings: result.timings,
      plan: result.plan,
      totalClientElapsedMs: Math.round((performance.now() - started) * 100) / 100,
      databaseCheckedAt: result.identity.checkedAt, readOnly: result.identity.readOnly,
      writes: 0, claimsChanged: false }, null, 2));
    return;
  }
  loadRootEnv();
  if (args['dry-run'] && (args.claim || args['release-claim'] || args.batch)) {
    throw new Error('--dry-run cannot be combined with --batch/--claim/--release-claim');
  }
  mkdirSync(editorialDir, { recursive: true });
  const releaseLock = await acquireLock(path.join(editorialDir, '.rewrite-register.lock'));
  try {
    const claimsPath = path.join(editorialDir, 'work', 'rewrite-claims.json');
    let claims = readClaims(claimsPath);
    if (args['release-claim']) {
      const before = claims.length;
      claims = claims.filter((claim) => claim.claimId !== String(args['release-claim']));
      if (claims.length === before) throw new Error(`Claim not found: ${args['release-claim']}`);
      atomicWrite(claimsPath, `${JSON.stringify({ updatedAt: new Date().toISOString(), claims }, null, 2)}\n`);
    }

    const claimedPageIds = new Set(claims.flatMap((claim) => claim.eventPageIds));
    const batchRequested = Boolean(args.batch || args.claim);
    const batchLimit = !batchRequested ? null : args.batch === true || !args.batch ? 25 : Number(args.batch);
    if (batchRequested && (!Number.isInteger(batchLimit) || batchLimit < 1 || batchLimit > 200)) throw new Error('--batch must be an integer from 1 to 200');
    if (args.batch && !args.claim) throw new Error('Transfer batch export requires --claim to reserve jobs');
    const dailyLimit = batchRequested
      ? Number(args['daily-limit'] == null ? (process.env.DAIBILET_EDITORIAL_DAILY_LIMIT || 200) : args['daily-limit'])
      : null;
    if (batchRequested && (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 10_000)) {
      throw new Error('--daily-limit / DAIBILET_EDITORIAL_DAILY_LIMIT must be an integer from 1 to 10000');
    }
    const exportedToday = batchRequested ? countDailyExports(editorialDir, claims) : 0;
    const dailyRemaining = batchRequested ? dailyLimit - exportedToday : null;
    if (batchRequested && dailyRemaining <= 0) throw new Error(`Daily editorial export limit reached (${dailyLimit} UTC tasks)`);
    const effectiveBatchLimit = batchRequested ? Math.min(batchLimit, dailyRemaining) : null;
    const snapshot = await readProductionSnapshot(batchRequested ? async ({ client, pageRows, syncRows, timings }) => {
      const preflightEntries = mapRowsToProducts(pageRows, syncMap(syncRows), claimedPageIds).entries;
      const selected = selectBatchCandidates(preflightEntries, effectiveBatchLimit);
      return { candidateEventPageIds: selected.map((entry) => entry.eventPageId), candidateSources: await readBatchSources(client, selected, timings) };
    } : null);
    const { entries, batchSources } = mapRowsToProducts(snapshot.pageRows, syncMap(snapshot.syncRows), claimedPageIds);
    const batchFacts = new Map();

    if (args['dry-run']) {
      console.log(JSON.stringify({
        ok: true,
        dryRun: true,
        database: snapshot.identity.database,
        checkedAt: snapshot.identity.checkedAt,
        ...countEntries(entries),
        unlinkedEventCount: snapshot.unlinkedEventCount,
        activeUnlinkedEventCount: snapshot.activeUnlinkedEventCount,
        queryTimings: snapshot.timings,
        filesWritten: false,
      }, null, 2));
      return;
    }

    if (batchRequested) {
      const candidateById = new Map(entries.map((entry) => [entry.eventPageId, entry]));
      const candidates = (snapshot.additional?.candidateEventPageIds || []).map((id) => candidateById.get(id)).filter(Boolean);
      if (candidates.length !== (snapshot.additional?.candidateEventPageIds || []).length) throw new Error('Candidate set changed inside read-only snapshot');
      const candidateSources = new Map((snapshot.additional?.candidateSources || []).map((item) => [item.eventPageId, item.variants]));
      const candidateFacts = new Map((snapshot.additional?.candidateSources || []).map((item) => [item.eventPageId, item.facts]));
      for (const candidate of candidates) {
        const sources = candidateSources.get(candidate.eventPageId) || [];
        candidate.sourceHash = sources.length === 1 ? sources[0].sourceHash : null;
        candidate.originalLength = sources.reduce((sum, source) => sum + source.plainText.length, 0);
        candidate.sourceVariantCount = sources.length;
        batchSources.set(candidate.eventPageId, sources);
        batchFacts.set(candidate.eventPageId, candidateFacts.get(candidate.eventPageId) || { products: [] });
      }
      const claimId = args.claim ? randomUUID() : null;
      if (args.claim && candidates.length) {
        const collision = candidates.find((entry) => claimedPageIds.has(entry.eventPageId));
        if (collision) throw new Error(`Page already claimed: ${collision.eventPageId}`);
        claims.push({
          claimId,
          agent: String(args.agent || 'unspecified'),
          startedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + CLAIM_TTL_MS).toISOString(),
          eventPageIds: candidates.map((entry) => entry.eventPageId),
        });
        claimedPageIds.clear();
        for (const claim of claims) for (const id of claim.eventPageIds) claimedPageIds.add(id);
        atomicWrite(claimsPath, `${JSON.stringify({ updatedAt: new Date().toISOString(), claims }, null, 2)}\n`);
      }
      const workBatch = {
        schemaVersion: 1,
        batchId: claimId || randomUUID(),
        generatedAt: new Date().toISOString(),
        claimId,
        agent: String(args.agent || 'unspecified'),
        rulesVersion: String(args['rules-version'] || 'eventpage-editorial-v1'),
        authorPromptVersion: 'ci-author-v1',
        editorPromptVersion: 'ci-editor-v1',
        databaseCheckedAt: snapshot.identity.checkedAt,
        items: candidates.map((entry) => ({
          ...entry,
          jobId: randomUUID(),
          entityType: 'EVENT_PAGE',
          mode: entry.previousReview?.reviewDecision === 'REVISE' ? 'REVISE' : 'REWRITE',
          attempt: Number(entry.previousReview?.attempts || 0) + 1,
          priorReview: entry.previousReview ? {
            attempts: entry.previousReview.attempts,
            feedback: entry.previousReview.feedback || [],
            errors: entry.previousReview.errors || [],
          } : null,
          productId: null,
          facts: batchFacts.get(entry.eventPageId) || { products: [] },
          sources: (batchFacts.get(entry.eventPageId)?.products || []).flatMap((product) =>
            (product.sourceReferences || []).map((source) => ({ eventId: product.eventId, ...source }))),
          sourceDescriptions: (batchSources.get(entry.eventPageId) || []).map((source) => ({
            sourceEventIds: source.eventIds,
            sourceHash: source.sourceHash,
            description: source.text,
          })),
        })),
      };
      const batchDir = path.join(editorialDir, 'batches');
      mkdirSync(batchDir, { recursive: true });
      const batchStamp = new Date().toISOString().replace(/[:.]/gu, '-');
      const batchPath = path.join(batchDir, `rewrite-batch-${batchStamp}${claimId ? `-${claimId.slice(0, 8)}` : ''}.json`);
      atomicWrite(batchPath, `${JSON.stringify(workBatch)}\n`);
      const transferDir = path.join(batchDir, workBatch.batchId);
      mkdirSync(transferDir, { recursive: true });
      const taskLines = workBatch.items.map((item) => JSON.stringify({
        schemaVersion: 1, batchId: workBatch.batchId, jobId: item.jobId,
        entityType: item.entityType, eventPageId: item.eventPageId, productId: item.productId,
        sourceEventIds: item.sourceEventIds, sourceHash: item.sourceHash, mode: item.mode,
        attempt: item.attempt, priorReview: item.priorReview,
        city: item.city, title: item.title, slug: item.slug, url: item.url,
        sourceDescriptions: item.sourceDescriptions.map((source) => ({
          sourceEventIds: source.sourceEventIds, sourceHash: source.sourceHash, text: source.description,
        })),
        facts: item.facts, sources: item.sources, rulesVersion: workBatch.rulesVersion,
        authorPromptVersion: workBatch.authorPromptVersion, editorPromptVersion: workBatch.editorPromptVersion,
      })).join('\n') + (workBatch.items.length ? '\n' : '');
      const tasksDigest = createHash('sha256').update(taskLines, 'utf8').digest('hex');
      const orderedJobIds = workBatch.items.map((item) => item.jobId);
      atomicWrite(path.join(transferDir, 'tasks.jsonl'), taskLines);
      atomicWrite(path.join(transferDir, 'manifest.json'), `${JSON.stringify({
        schemaVersion: 1, batchId: workBatch.batchId, generatedAt: workBatch.generatedAt,
        taskCount: workBatch.items.length, jobIds: orderedJobIds, tasksSha256: tasksDigest,
        rulesVersion: workBatch.rulesVersion, authorPromptVersion: workBatch.authorPromptVersion,
        editorPromptVersion: workBatch.editorPromptVersion, leaseId: claimId,
      }, null, 2)}\n`);
      atomicWrite(path.join(transferDir, 'READY'), `${workBatch.batchId}\n${tasksDigest}\n`);
      const regenerated = mapRowsToProducts(snapshot.pageRows, syncMap(snapshot.syncRows), claimedPageIds).entries;
      await writeRegistry(regenerated, snapshot, claims, { batchPath, claimId });
      console.log(JSON.stringify({ ok: true, batchPath, transferDir, batchId: workBatch.batchId, claimId, count: candidates.length, claimed: Boolean(args.claim),
        dailyLimit, exportedToday, dailyRemaining,
        candidatePool: countEntries(entries), queryTimings: snapshot.timings,
        databaseCheckedAt: snapshot.identity.checkedAt, unlinkedEventCount: snapshot.unlinkedEventCount,
        activeUnlinkedEventCount: snapshot.activeUnlinkedEventCount }, null, 2));
      return;
    }

    await writeRegistry(entries, snapshot, claims, {
      unlinkedEventCount: snapshot.unlinkedEventCount,
      activeUnlinkedEventCount: snapshot.activeUnlinkedEventCount,
        queryTimings: snapshot.timings,
    });
    console.log(JSON.stringify({
      ok: true,
      database: snapshot.identity.database,
      checkedAt: snapshot.identity.checkedAt,
      ...countEntries(entries),
      unlinkedEventCount: snapshot.unlinkedEventCount,
      activeUnlinkedEventCount: snapshot.activeUnlinkedEventCount,
      queryTimings: snapshot.timings,
      register: path.join(editorialDir, 'rewrite-register.json'),
      queue: path.join(editorialDir, 'rewrite-queue.csv'),
    }, null, 2));
  } finally {
    releaseLock();
  }
}

function countEntries(entries) {
  const counts = { eventPages: entries.length, activeProducts: 0, activeRewriteMarkers: 0, activeRewriteDraftNoindex: 0,
    approved: 0, pendingActive: 0, inProgress: 0, needsReview: 0, blocked: 0, eligibleCandidates: 0, excludedByEligibility: 0, eligibilityBlockers: {} };
  for (const entry of entries) {
    if (entry.isActive) counts.activeProducts += 1;
    if (entry.hasActiveRewriteMarker) counts.activeRewriteMarkers += 1;
    if (entry.hasActiveRewriteMarker && entry.pageStatus === 'DRAFT' && !entry.isIndexable) counts.activeRewriteDraftNoindex += 1;
    if (entry.rewriteStatus === 'APPROVED') counts.approved += 1;
    if (entry.rewriteStatus === 'PENDING' && entry.isActive) counts.pendingActive += 1;
    if (entry.rewriteStatus === 'IN_PROGRESS') counts.inProgress += 1;
    if (entry.rewriteStatus === 'NEEDS_REVIEW') counts.needsReview += 1;
    if (entry.rewriteStatus === 'BLOCKED') counts.blocked += 1;
    if (entry.eligibleForRewrite) counts.eligibleCandidates += 1;
    else if (entry.isActive && entry.rewriteStatus === 'PENDING') {
      counts.excludedByEligibility += 1;
      for (const reason of entry.eligibilityBlockers || []) counts.eligibilityBlockers[reason] = (counts.eligibilityBlockers[reason] || 0) + 1;
    }
  }
  return counts;
}

async function writeRegistry(entries, snapshot, claims, extra = {}) {
  const registry = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    databaseCheckedAt: snapshot.identity.checkedAt,
    database: snapshot.identity.database,
    serverVersion: snapshot.identity.serverVersion,
    sourceSyncs: Object.fromEntries(syncMap(snapshot.syncRows)),
    counts: {
      ...countEntries(entries),
      unlinkedEventCount: extra.unlinkedEventCount ?? null,
      activeUnlinkedEventCount: extra.activeUnlinkedEventCount ?? null,
    },
    entries,
  };
  const registryPath = path.join(editorialDir, 'rewrite-register.json');
  const queuePath = path.join(editorialDir, 'rewrite-queue.csv');
  atomicWrite(registryPath, `${JSON.stringify(registry)}\n`);
  atomicWrite(queuePath, toQueueCsv(entries));
  const snapshotsDir = path.join(editorialDir, 'snapshots');
  mkdirSync(snapshotsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
  atomicWrite(path.join(snapshotsDir, `register-${stamp}.json.gz`), gzipSync(Buffer.from(JSON.stringify(registry)), { level: 9 }));
  atomicWrite(path.join(snapshotsDir, `claims-${stamp}.json.gz`), gzipSync(Buffer.from(JSON.stringify({ claims, ...extra })), { level: 9 }));
}

export { CLOSED_SESSION_STATES, getProductQueries };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`build-active-rewrites-register ERROR: ${error?.stack || error}`);
    process.exitCode = 1;
  });
}
