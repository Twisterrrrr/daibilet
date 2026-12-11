import { randomUUID } from 'node:crypto';
import { editorialSourceHash } from './editorial-text.js';
import { eventPageDraftEditorialRouteSql } from './event-page-editorial-route-contract.js';

const EDITORIAL_STATUSES = new Set(['DRAFT', 'REVIEW', 'READY']);
const ROUTE_KINDS = new Set(['CANDIDATE', 'HISTORICAL', 'CURRENT']);
const MAX_EVENT_PAGE_MERGE_SOURCES = 500;
const MAX_CONTENT_BYTES = 200_000;
const MAX_EVENT_PAGE_BATCH_APPEND_IDS = 5_000;
const EVENT_PAGE_BATCH_INSERT_SIZE = 500;
const EVENT_PAGE_SEO_ALGORITHM_VERSION = 'eventpage-indexability-v1';
const HARRY_POTTER_SPB_CITY_ID = 'city_498817';
const HARRY_POTTER_SPB_VENUE_ID = 'venue_683e8e0935b8fc7a60f565d3';
const HARRY_POTTER_SPB_MERGE_KEY = 'harry-potter-spb';
const HARRY_POTTER_SPB_TITLE = 'Музей Гарри Поттера';
const HARRY_POTTER_SPB_SLUG = 'muzei-garri-pottera-sankt-peterburg';
const CITY_TRANSLITERATION = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

function citySlug(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized || ['не указан', 'не указано', 'unknown', 'без города'].includes(normalized)) return '';
  return normalized.split('')
    .map((char) => CITY_TRANSLITERATION[char] ?? char).join('')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-');
}

function transliterateEventSlug(value) {
  return String(value || '').trim().toLowerCase().normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .split('').map((char) => CITY_TRANSLITERATION[char] ?? char).join('')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-');
}

/** Remove only the provider token that is also the Event's internal identity. */
export function eventPageCandidateSlug(eventSlug, eventId) {
  const slug = String(eventSlug || '').trim().toLowerCase();
  const id = String(eventId || '').trim().toLowerCase();
  const identity = id.split('_').at(-1) || '';
  const isRecognizedIdentity = /^[a-f0-9]{24}$/.test(identity) || /^\d+$/.test(identity);
  let withoutIdentity = slug;
  if (isRecognizedIdentity) {
    const providerPrefix = `tc-${identity}-`;
    if (slug.startsWith(providerPrefix)) {
      withoutIdentity = slug.slice(providerPrefix.length);
    } else if (slug.endsWith(`-${identity}`)) {
      withoutIdentity = slug.slice(0, -(identity.length + 1));
    }
  }
  return transliterateEventSlug(withoutIdentity) || transliterateEventSlug(eventId) || 'event';
}

function isHarryPotterNumberedCombo(event) {
  if (String(event?.status || '').toUpperCase() === 'HIDDEN') return false;
  return String(event?.primaryCityId || '') === HARRY_POTTER_SPB_CITY_ID &&
    String(event?.venueId || '') === HARRY_POTTER_SPB_VENUE_ID &&
    /^комбо\s+[1-7]\s*$/iu.test(String(event?.title || '').trim());
}

async function markHarryPotterComboForMerge(client, eventId) {
  const result = await client.query(`
    INSERT INTO "EventOverride" ("id", "eventId", title, "mergeGroupKey", "updatedAt")
    VALUES ($1, $2, $3, $4, now())
    ON CONFLICT ("eventId") DO UPDATE SET
      title = EXCLUDED.title,
      "mergeGroupKey" = EXCLUDED."mergeGroupKey",
      "updatedAt" = now()
    WHERE "EventOverride"."mergeGroupKey" IS NULL
      OR "EventOverride"."mergeGroupKey" = EXCLUDED."mergeGroupKey"
    RETURNING "eventId"
  `, [randomUUID(), eventId, HARRY_POTTER_SPB_TITLE, HARRY_POTTER_SPB_MERGE_KEY]);
  return result.rows.length === 1;
}

async function isEmptyHarryPotterDraftShell(client, pageId) {
  const result = await client.query(`
    SELECT page.id
    FROM "EventPage" page
    WHERE page.id = $1 AND page.status = 'DRAFT' AND page."publishedAt" IS NULL
      AND page."isIndexable" IS FALSE AND page.summary IS NULL
      AND page.content = '{"sections":[]}'::jsonb
      AND (SELECT count(*) FROM "EventPageEvent" link WHERE link."eventPageId" = page.id) = 1
      AND (SELECT count(*) FROM "EventPageRevision" revision WHERE revision."eventPageId" = page.id) = 1
      AND (SELECT count(*) FROM "EventPageRoute" route WHERE route."eventPageId" = page.id) = 1
      AND EXISTS (
        SELECT 1 FROM "EventPageRoute" route
        WHERE route."eventPageId" = page.id AND route.kind = 'CANDIDATE'
          AND route.source = 'event-page-draft' AND route.path = '/events/' || page.slug
      )
  `, [pageId]);
  return result.rows.length === 1;
}

async function isSafeHarryPotterDraftTarget(client, pageId) {
  const result = await client.query(`
    SELECT page.id
    FROM "EventPage" page
    WHERE page.id = $1 AND page.status = 'DRAFT' AND page."publishedAt" IS NULL
      AND page."isIndexable" IS FALSE AND page.summary IS NULL
      AND page.content = '{"sections":[]}'::jsonb
  `, [pageId]);
  return result.rows.length === 1;
}

async function renameHarryPotterDraftPage(client, pageId) {
  const currentResult = await client.query(`SELECT * FROM "EventPage" WHERE id = $1 FOR UPDATE`, [pageId]);
  const current = currentResult.rows[0];
  if (!current) return null;
  if (current.slug === HARRY_POTTER_SPB_SLUG) return { id: current.id, slug: current.slug };
  if (!(await isEmptyHarryPotterDraftShell(client, pageId))) return { id: current.id, slug: current.slug };

  const newPath = `/events/${HARRY_POTTER_SPB_SLUG}`;
  const pathConflict = await client.query(`
    SELECT 1 FROM "EventPage" WHERE slug = $1 AND id <> $2
    UNION ALL
    SELECT 1 FROM "EventPageRoute" WHERE path = $3 AND "eventPageId" <> $2
    LIMIT 1
  `, [HARRY_POTTER_SPB_SLUG, pageId, newPath]);
  if (pathConflict.rows.length) return { id: current.id, slug: current.slug };

  await client.query(`
    UPDATE "EventPageRoute" SET source = 'reused-draft-shell'
    WHERE "eventPageId" = $1 AND path = '/events/' || $2 AND kind = 'CANDIDATE'
  `, [pageId, current.slug]);
  await client.query(`
    UPDATE "EventPage" SET slug = $2, title = $3, "seoH1" = $3, "seoTitle" = $4, "updatedAt" = now()
    WHERE id = $1
  `, [pageId, HARRY_POTTER_SPB_SLUG, HARRY_POTTER_SPB_TITLE, `${HARRY_POTTER_SPB_TITLE} | Дайбилет`]);
  await client.query(`
    INSERT INTO "EventPageRoute" (id, "eventPageId", path, kind, source)
    VALUES ($1, $2, $3, 'CANDIDATE', 'event-page-draft')
    ON CONFLICT (path) DO NOTHING
  `, [randomUUID(), pageId, newPath]);
  const query = (text, params) => client.query(text, params);
  const sourceState = await currentSourceState(query, pageId);
  await appendPageRevision(query, pageId, { ...current, slug: HARRY_POTTER_SPB_SLUG, title: HARRY_POTTER_SPB_TITLE }, {
    changeNote: 'Черновик комбо объединён в EventPage Музея Гарри Поттера',
    sourceState,
  });
  return { id: pageId, slug: HARRY_POTTER_SPB_SLUG };
}

async function consolidateHarryPotterDraftPages(client, eventId) {
  const group = await client.query(`
    SELECT DISTINCT page.id, page.slug, page."createdAt"
    FROM "EventPageEvent" page_link
    JOIN "EventPage" page ON page.id = page_link."eventPageId"
    JOIN "Event" linked_event ON linked_event.id = page_link."eventId"
    JOIN "EventOverride" linked_override ON linked_override."eventId" = linked_event.id
    WHERE linked_override."mergeGroupKey" = $1
      AND linked_event."primaryCityId" = $2 AND linked_event."venueId" = $3
    ORDER BY page."createdAt", page.id
  `, [HARRY_POTTER_SPB_MERGE_KEY, HARRY_POTTER_SPB_CITY_ID, HARRY_POTTER_SPB_VENUE_ID]);
  if (!group.rows.length) return null;

  const canonical = group.rows.find((page) => page.slug === HARRY_POTTER_SPB_SLUG);
  let target = canonical || group.rows[0];
  if (!(await isSafeHarryPotterDraftTarget(client, target.id))) return null;
  if (!canonical && !(await isEmptyHarryPotterDraftShell(client, target.id))) return null;
  for (const page of group.rows) {
    if (page.id !== target.id && !(await isEmptyHarryPotterDraftShell(client, page.id))) return null;
  }

  if (!canonical && await isEmptyHarryPotterDraftShell(client, target.id)) {
    const renamed = await renameHarryPotterDraftPage(client, target.id);
    if (renamed?.slug === HARRY_POTTER_SPB_SLUG) target = { ...target, slug: renamed.slug };
  }

  const linked = await client.query(`
    SELECT DISTINCT page_link."eventId", linked_event.title
    FROM "EventPageEvent" page_link
    JOIN "Event" linked_event ON linked_event.id = page_link."eventId"
    JOIN "EventOverride" linked_override ON linked_override."eventId" = linked_event.id
    WHERE linked_override."mergeGroupKey" = $1
      AND linked_event."primaryCityId" = $2 AND linked_event."venueId" = $3
    ORDER BY page_link."eventId"
  `, [HARRY_POTTER_SPB_MERGE_KEY, HARRY_POTTER_SPB_CITY_ID, HARRY_POTTER_SPB_VENUE_ID]);
  const currentEvent = await client.query(`SELECT id, title FROM "Event" WHERE id = $1`, [eventId]);
  const currentProductKey = normalizeEventProductTitle(currentEvent.rows[0]?.title);
  const alreadyLinkedProduct = linked.rows.some((row) => normalizeEventProductTitle(row.title) === currentProductKey);
  const eventIds = [...new Set([
    ...linked.rows.map((row) => row.eventId),
    ...(!alreadyLinkedProduct && currentProductKey ? [eventId] : []),
  ])];
  if (group.rows.length > 1 || (!alreadyLinkedProduct && currentProductKey)) {
    const adapter = { transaction: (callback) => callback({ query: (sql, params) => client.query(sql, params) }) };
    await replaceAdminEventPageEvents(adapter, target.id, {
      eventIds,
      changeNote: 'Одна EventPage на музей; каждый вид комбо представлен одной билетной опцией, слоты остаются у поставщика',
    });
  }

  return { id: target.id, slug: target.slug };
}

function requiredText(value, field, max = 500) {
  if (typeof value !== 'string') throw new Error(`${field} is required`);
  const result = value.trim();
  if (!result || result.length > max) throw new Error(`${field} must be 1-${max} characters`);
  return result;
}

function optionalText(value, field, max = 2000) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > max) throw new Error(`${field} must be at most ${max} characters`);
  return value.trim() || null;
}

function normalizeEventProductTitle(value) {
  return String(value || '')
    .replace(/^\s*(?:\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?|\d{1,2}\s+[а-яё]+(?:\s+\d{4})?)\s*[/|—–:-]+\s*/iu, '')
    .replace(/(?<!\d)\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?(?!\d)|(?<!\d)\d{1,2}\s+[а-яё]+(?:\s+\d{4})?(?!\w)/giu, ' ')
    .replace(/\(\s*(?:пн|вт|ср|чт|пт|сб|вс|понедельник|вторник|среда|четверг|пятница|суббота|воскресенье)\s*\)/giu, ' ')
    .replace(/[-\s]+(?:[0-9a-f]{24}|[0-9a-f]{32})\s*$/iu, '')
    .toLocaleLowerCase('ru')
    .replace(/ё/gu, 'е')
    .replace(/[^\p{L}\p{N}_]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Resolve an imported Event to a previously reviewed merge group. Provider IDs
 * identify source rows, not products, so the match also requires the same
 * provider, city, venue and normalized product title, plus exactly one linked
 * EventPage carrying an explicit mergeGroupKey.
 */
export function classifyReviewedMergeCandidates(candidates, anchors) {
  const anchorsByIdentity = new Map();
  for (const anchor of anchors || []) {
    const key = JSON.stringify([
      String(anchor.sourceId || ''),
      String(anchor.cityId || ''),
      String(anchor.venueId || ''),
      normalizeEventProductTitle(anchor.title),
    ]);
    if (!String(anchor.sourceId || '') || !String(anchor.cityId || '') || !String(anchor.venueId || '') || !normalizeEventProductTitle(anchor.title)) continue;
    const matches = anchorsByIdentity.get(key) || new Map();
    const targetKey = JSON.stringify([String(anchor.eventPageId || ''), String(anchor.mergeGroupKey || '')]);
    matches.set(targetKey, {
      eventPageId: String(anchor.eventPageId || ''),
      slug: String(anchor.slug || ''),
      mergeGroupKey: String(anchor.mergeGroupKey || ''),
    });
    anchorsByIdentity.set(key, matches);
  }

  const decisions = [];
  for (const candidate of candidates || []) {
    const sourceIds = [...new Set((candidate.sourceIds || [candidate.sourceId]).map((value) => String(value || '')).filter(Boolean))];
    const matchesByTarget = new Map();
    for (const sourceId of sourceIds) {
      const candidateKey = JSON.stringify([
        sourceId,
        String(candidate.cityId || ''),
        String(candidate.venueId || ''),
        normalizeEventProductTitle(candidate.title),
      ]);
      for (const match of anchorsByIdentity.get(candidateKey)?.values() || []) {
        matchesByTarget.set(JSON.stringify([match.eventPageId, match.mergeGroupKey]), match);
      }
    }
    const matches = [...matchesByTarget.values()];
    const existingMergeGroupKey = String(candidate.mergeGroupKey || '');
    const eligible = matches.filter((match) => !existingMergeGroupKey || match.mergeGroupKey === existingMergeGroupKey);
    if (eligible.length === 1) {
      decisions.push({ eventId: String(candidate.id), status: 'ATTACH_REVIEWED_GROUP', ...eligible[0] });
    } else if (matches.length > 0) {
      decisions.push({ eventId: String(candidate.id), status: 'REVIEW_REQUIRED', reason: 'AMBIGUOUS_REVIEWED_GROUP' });
    } else {
      decisions.push({ eventId: String(candidate.id), status: 'NO_MATCH' });
    }
  }
  return decisions;
}

function normalizeSlug(value) {
  const slug = requiredText(value, 'slug', 180).toLowerCase();
  if (!/^[a-z0-9а-яё]+(?:-[a-z0-9а-яё]+)*$/i.test(slug)) throw new Error('slug has invalid format');
  return slug;
}

function normalizeContent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('content must be an object');
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_CONTENT_BYTES) throw new Error('EventPage content is too large');
  return value;
}

function normalizeEventIds(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 50) throw new Error('eventIds must contain 1-50 Event ids');
  const ids = value.map((id) => requiredText(id, 'eventId', 120));
  if (new Set(ids).size !== ids.length) throw new Error('eventIds must be unique');
  return ids;
}

function normalizeEventPageBatchAppendIds(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_EVENT_PAGE_BATCH_APPEND_IDS) {
    throw new Error(`eventIds must contain 1-${MAX_EVENT_PAGE_BATCH_APPEND_IDS} Event ids for batch append`);
  }
  const ids = value.map((id) => requiredText(id, 'eventId', 120));
  if (new Set(ids).size !== ids.length) throw new Error('eventIds must be unique within the batch');
  return ids;
}

function normalizePage(payload, { creating = false } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid EventPage payload');
  const hasContent = Object.prototype.hasOwnProperty.call(payload, 'content');
  const hasHeroImageUrl = Object.prototype.hasOwnProperty.call(payload, 'heroImageUrl');
  const heroImageUrl = hasHeroImageUrl ? optionalText(payload.heroImageUrl, 'heroImageUrl', 2000) : undefined;
  if (heroImageUrl && !heroImageUrl.startsWith('/') && !/^https:\/\//iu.test(heroImageUrl)) {
    throw new Error('heroImageUrl must be a site-relative path or HTTPS URL');
  }
  if (heroImageUrl?.startsWith('//')) throw new Error('heroImageUrl must not be protocol-relative');
  const page = {
    slug: normalizeSlug(payload.slug),
    title: requiredText(payload.title, 'title', 500),
    summary: optionalText(payload.summary, 'summary', 4000),
    heroImageUrl: creating ? (heroImageUrl ?? null) : heroImageUrl,
    hasHeroImageUrl: creating || hasHeroImageUrl,
    content: hasContent ? normalizeContent(payload.content) : creating ? normalizeContent({}) : undefined,
    hasContent,
    seoH1: optionalText(payload.seoH1, 'seoH1', 500),
    seoTitle: optionalText(payload.seoTitle, 'seoTitle', 500),
    seoDescription: optionalText(payload.seoDescription, 'seoDescription', 2000),
    canonicalPath: optionalText(payload.canonicalPath, 'canonicalPath', 1000),
    isIndexable: payload.isIndexable == null ? undefined : Boolean(payload.isIndexable),
    changeNote: optionalText(payload.changeNote, 'changeNote', 1000),
  };
  if (page.canonicalPath && (!page.canonicalPath.startsWith('/events/') || page.canonicalPath.includes('?') || page.canonicalPath.includes('#'))) {
    throw new Error('canonicalPath must be a path under /events without query or fragment');
  }
  if (creating) page.eventIds = normalizeEventIds(payload.eventIds);
  else if (payload.status != null) {
    if (!EDITORIAL_STATUSES.has(payload.status)) throw new Error('Invalid EventPage status');
    page.status = payload.status;
  }
  if (page.isIndexable === true && page.status && page.status !== 'READY') {
    throw new Error('Only READY EventPages can be indexable');
  }
  return page;
}

function pageSnapshot(page) {
  return {
    slug: page.slug,
    title: page.title,
    summary: page.summary,
    heroImageUrl: page.heroImageUrl ?? null,
    content: page.content,
    seoH1: page.seoH1,
    seoTitle: page.seoTitle,
    seoDescription: page.seoDescription,
    canonicalPath: page.canonicalPath,
  };
}

async function currentSourceState(query, id) {
  const events = await query(`SELECT "eventId", position, role, "sourceSnapshot" FROM "EventPageEvent" WHERE "eventPageId" = $1 ORDER BY position`, [id]);
  const routes = await query(`SELECT path, kind, source, "createdAt" FROM "EventPageRoute" WHERE "eventPageId" = $1 ORDER BY "createdAt"`, [id]);
  const tourGroup = await query(`SELECT "tourGroupId" FROM "EventPage" WHERE id = $1`, [id]);
  return { events: events.rows, routes: routes.rows, tourGroupId: tourGroup.rows[0]?.tourGroupId ?? null };
}

async function appendPageRevision(query, id, page, { changeNote = null, actorId = null, sourceState = null } = {}) {
  const version = await query(`SELECT COALESCE(MAX(version), 0) + 1 AS version FROM "EventPageRevision" WHERE "eventPageId" = $1`, [id]);
  const snapshot = sourceState ?? await currentSourceState(query, id);
  await query(`
    INSERT INTO "EventPageRevision" (id, "eventPageId", version, content, "sourceSnapshot", "changeNote", "createdBy")
    VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)
  `, [randomUUID(), id, version.rows[0].version, JSON.stringify(pageSnapshot(page)), JSON.stringify(snapshot), changeNote, actorId]);
}

function validateEditorialItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid editorial batch item');
  for (const key of ['eventPageId', 'slug', 'sourceHash', 'activeEditorialText']) {
    if (typeof item[key] !== 'string' || !item[key].trim()) throw new Error(`Editorial batch item is missing ${key}`);
  }
  const sourceEventIds = Array.isArray(item.sourceEventIds) ? item.sourceEventIds : [item.eventId];
  if (!sourceEventIds.length || sourceEventIds.some((id) => typeof id !== 'string' || !id.trim())
    || new Set(sourceEventIds).size !== sourceEventIds.length) throw new Error(`Editorial batch item has invalid sourceEventIds: ${item.slug}`);
  if (!/^\/events\/[a-z0-9-]+$/u.test(item.slug)) throw new Error(`Invalid EventPage path: ${item.slug}`);
  const body = item.activeEditorialText.trim();
  if (body.length > 50_000 || body.split(/\n\s*\n/u).map((part) => part.replace(/[#*_>`]/gu, '').trim()).filter((part) => part.length >= 80).length < 2) {
    throw new Error(`Editorial rewrite must have at least two substantial paragraphs: ${item.slug}`);
  }
  if (/\bEventPage\b/iu.test(body)) throw new Error(`Editorial text contains an internal term: ${item.slug}`);
  if (item.qualityScore != null && (!Number.isFinite(item.qualityScore) || item.qualityScore < 90)) throw new Error(`Editorial quality score below threshold: ${item.slug}`);
}

/**
 * Atomically imports editorial text only. It preserves routes, event links,
 * SEO/indexability fields and every non-editorial content property.
 */
export async function importAdminEventPageEditorialBatch(db, batch, actorId = null, { dryRun = false } = {}) {
  if (!batch || !Array.isArray(batch.importable) || batch.importable.length < 1 || batch.importable.length > 100) {
    throw new Error('Editorial batch must contain 1–100 importable records');
  }
  const items = batch.importable;
  for (const item of items) validateEditorialItem(item);
  const uniquePages = new Set(items.map((item) => item.eventPageId));
  const allSourceEventIds = items.flatMap((item) => item.sourceEventIds || [item.eventId]);
  const uniqueEvents = new Set(allSourceEventIds);
  if (uniquePages.size !== items.length || uniqueEvents.size !== allSourceEventIds.length) throw new Error('Editorial batch contains duplicate EventPage or Event IDs');
  const draftRouteContract = eventPageDraftEditorialRouteSql('page');

  return db.transaction(async ({ query }) => {
    await query(dryRun
      ? 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE, READ ONLY'
      : 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
    const result = await query(`
      SELECT page.*,
        COALESCE(links.rows, '[]'::jsonb) AS "linkState",
        COALESCE(links.ids, '[]'::jsonb) AS "linkedEventIds",
        COALESCE(sources.rows, '[]'::jsonb) AS "effectiveSources",
        COALESCE(sources.variants, 0) AS "sourceVariantCount",
        COALESCE(availability."hasSaleable", false) AS "hasSaleable",
        COALESCE(routes.rows, '[]'::jsonb) AS "routeState",
        (${draftRouteContract.hasCanonicalCandidateRoute}) AS "hasCanonicalCandidateRoute",
        (${draftRouteContract.hasConflictingRouteOwner}) AS "hasConflictingRouteOwner",
        (${draftRouteContract.hasNoncanonicalCandidateRoute}) AS "hasNoncanonicalCandidateRoute",
        COALESCE(routes."hasNoncanonicalCurrentRoute", false) AS "hasNoncanonicalCurrentRoute",
        COALESCE(related."hasRewrite", false) AS "relatedHasRewrite",
        COALESCE(duplicates.has, false) AS "hasUnresolvedDuplicate",
        COALESCE(merges.has, false) AS "hasMergeConflict",
        COALESCE(revisions.max_version, 0) AS "maxRevisionVersion"
      FROM "EventPage" page
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('eventId', link."eventId", 'position', link.position, 'role', link.role,
          'sourceSnapshot', link."sourceSnapshot") ORDER BY link.position, link."eventId") AS rows,
          jsonb_agg(link."eventId" ORDER BY link.position, link."eventId") AS ids
        FROM "EventPageEvent" link WHERE link."eventPageId" = page.id
      ) links ON true
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('eventId', event.id,
          'description', COALESCE(NULLIF(BTRIM(override.description), ''), event.description)) ORDER BY event.id) AS rows,
          COUNT(DISTINCT NULLIF(BTRIM(COALESCE(NULLIF(BTRIM(override.description), ''), event.description)), ''))::int AS variants
        FROM "EventPageEvent" link JOIN "Event" event ON event.id = link."eventId"
        LEFT JOIN "EventOverride" override ON override."eventId" = event.id
        WHERE link."eventPageId" = page.id
      ) sources ON true
      LEFT JOIN LATERAL (
        SELECT bool_or(event.status NOT IN ('DRAFT','HIDDEN')
          AND lower(coalesce(event."sourceStatus",'')) NOT IN ('widget_blocked','paused','suspended','stopped','cancelled','canceled','draft','hidden','stand_by','closed','sales_closed','sale_closed','not_for_sale')
          AND EXISTS (SELECT 1 FROM "EventOffer" offer WHERE offer."eventId" = event.id AND offer.active IS TRUE)
          AND (EXISTS (SELECT 1 FROM "EventSession" session WHERE session."eventId" = event.id
            AND session."startsAt" >= now() AND session."isActive" IS NOT FALSE AND session."cancelledAt" IS NULL AND session."archivedAt" IS NULL
            AND lower(coalesce(session."sourceStatus",'')) NOT IN ('widget_blocked','paused','suspended','stopped','cancelled','canceled','draft','hidden','stand_by','closed','sales_closed','sale_closed','not_for_sale'))
            OR ((event."openDateValidFrom" IS NOT NULL OR event."openDateValidTo" IS NOT NULL OR coalesce(event."openDateValidDays",0)>0)
              AND (event."openDateValidFrom" IS NULL OR event."openDateValidFrom" <= now())
              AND (event."openDateValidTo" IS NULL OR event."openDateValidTo" >= now())))) AS "hasSaleable"
        FROM "EventPageEvent" link JOIN "Event" event ON event.id = link."eventId"
        WHERE link."eventPageId" = page.id
      ) availability ON true
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('path', route.path, 'kind', route.kind, 'source', route.source, 'createdAt', route."createdAt") ORDER BY route."createdAt") AS rows,
          bool_or(route.kind = 'CURRENT' AND route.path <> '/events/' || page.slug) AS "hasNoncanonicalCurrentRoute"
        FROM "EventPageRoute" route WHERE route."eventPageId" = page.id
      ) routes ON true
      LEFT JOIN LATERAL (
        SELECT bool_or(sibling.content #>> '{activeEditorialText,status}' = 'ACTIVE_EDITORIAL_REWRITE') AS "hasRewrite"
        FROM "EventPage" sibling WHERE page."tourGroupId" IS NOT NULL AND sibling."tourGroupId" = page."tourGroupId" AND sibling.id <> page.id
      ) related ON true
      LEFT JOIN LATERAL (
        SELECT EXISTS (SELECT 1 FROM "EventPageEvent" own_link
          JOIN "Event" own_event ON own_event.id = own_link."eventId"
          JOIN "EventPageEvent" other_link ON other_link."eventPageId" <> page.id
          JOIN "EventPage" other_page ON other_page.id = other_link."eventPageId"
          JOIN "Event" other_event ON other_event.id = other_link."eventId"
          WHERE own_link."eventPageId" = page.id
            AND lower(regexp_replace(btrim(own_event.title),'\\s+',' ','g')) = lower(regexp_replace(btrim(other_event.title),'\\s+',' ','g'))
            AND own_event."primaryCityId" IS NOT DISTINCT FROM other_event."primaryCityId" AND own_event."venueId" IS NOT DISTINCT FROM other_event."venueId"
            AND COALESCE(page."tourGroupId", page.id) <> COALESCE(other_page."tourGroupId", other_page.id)) AS has
      ) duplicates ON true
      LEFT JOIN LATERAL (
        SELECT EXISTS (SELECT 1 FROM "EventPageEvent" own_link JOIN "EventOverride" own_override ON own_override."eventId"=own_link."eventId"
          JOIN "EventPageEvent" other_link ON other_link."eventPageId"<>page.id JOIN "EventOverride" other_override ON other_override."eventId"=other_link."eventId"
          WHERE own_link."eventPageId"=page.id AND own_override."mergeGroupKey" IS NOT NULL AND own_override."mergeGroupKey"=other_override."mergeGroupKey") AS has
      ) merges ON true
      LEFT JOIN LATERAL (SELECT MAX(version)::int AS max_version FROM "EventPageRevision" WHERE "eventPageId" = page.id) revisions ON true
      WHERE page.id = ANY($1::text[])
      ORDER BY page.id
      ${dryRun ? '' : 'FOR UPDATE OF page'}
    `, [items.map((item) => item.eventPageId)]);
    const pagesById = new Map(result.rows.map((page) => [page.id, page]));
    if (pagesById.size !== items.length) throw new Error(`Some EventPages are missing: expected ${items.length}, found ${pagesById.size}`);
    const preflight = [];
    const alreadyApplied = [];
    for (const item of items) {
      const page = pagesById.get(item.eventPageId);
      if (page.slug !== item.slug.replace(/^\/events\//u, '')) throw new Error(`EventPage/slug mismatch: ${item.slug}`);
      if (page.status !== 'DRAFT' || page.isIndexable !== false || page.publishedAt != null) throw new Error(`Only DRAFT/noindex EventPages can be imported: ${item.slug}`);
      if (page.canonicalPath && page.canonicalPath !== `/events/${page.slug}`) throw new Error(`EventPage has a non-canonical path: ${item.slug}`);
      const activeMarker = page.content?.activeEditorialText;
      const isIdempotentReplay = activeMarker?.status === 'ACTIVE_EDITORIAL_REWRITE'
        && Boolean(item.jobId) && activeMarker.jobId === item.jobId && activeMarker.sourceHash === item.sourceHash;
      if (activeMarker?.status === 'ACTIVE_EDITORIAL_REWRITE' && !isIdempotentReplay) throw new Error(`Active editorial rewrite already exists: ${item.slug}`);
      const expectedEventIds = [...(item.sourceEventIds || [item.eventId])].sort();
      const actualEventIds = [...page.linkedEventIds].sort();
      if (actualEventIds.length !== expectedEventIds.length || actualEventIds.some((id, index) => id !== expectedEventIds[index])) throw new Error(`EventPage ↔ Event ID relation changed: ${item.slug}`);
      if (page.hasConflictingRouteOwner) throw new Error(`Canonical route is owned by another EventPage: ${item.slug}`);
      if (page.hasNoncanonicalCandidateRoute) throw new Error(`EventPage has a conflicting CANDIDATE route: ${item.slug}`);
      if (page.hasNoncanonicalCurrentRoute) throw new Error(`EventPage has a conflicting CURRENT route: ${item.slug}`);
      if (!page.hasCanonicalCandidateRoute) throw new Error(`Canonical CANDIDATE route is missing: ${item.slug}`);
      if (!page.hasSaleable) throw new Error(`No active saleable product remains: ${item.slug}`);
      if (page.relatedHasRewrite) throw new Error(`A related tour EventPage already has an active rewrite: ${item.slug}`);
      if (page.hasUnresolvedDuplicate) throw new Error(`Unresolved duplicate product: ${item.slug}`);
      if (page.hasMergeConflict) throw new Error(`Unresolved merge group: ${item.slug}`);
      if (page.sourceVariantCount > 1) throw new Error(`Conflicting effective descriptions: ${item.slug}`);
      const sourceRows = (page.effectiveSources || []).filter((source) => typeof source.description === 'string' && source.description.trim());
      const sourceHashes = [...new Set(sourceRows.map((source) => editorialSourceHash(source.description)))];
      if (!sourceRows.length || sourceHashes.length !== 1 || sourceHashes[0] !== item.sourceHash) throw new Error(`Effective source changed or conflicts since review: ${item.slug}`);
      if (isIdempotentReplay) {
        alreadyApplied.push({ eventPageId: page.id, jobId: item.jobId, idempotent: true });
        continue;
      }
      const state = { events: page.linkState, routes: page.routeState, tourGroupId: page.tourGroupId ?? null,
        sourceDescriptions: sourceRows.map((source) => ({ eventId: source.eventId, sourceHash: item.sourceHash, usedAsEditorialContent: false })) };
      preflight.push({ item, page, sourceRows, state });
    }

    if (dryRun) return { ok: true, dryRun: true, checked: preflight.length + alreadyApplied.length, written: 0, idempotent: alreadyApplied.length, pages: preflight.map(({ item }) => ({ eventPageId: item.eventPageId, slug: item.slug, sourceEventIds: item.sourceEventIds || [item.eventId] })), alreadyApplied };
    if (preflight.length === 0) return { ok: true, dryRun: false, checked: alreadyApplied.length, written: 0, idempotent: alreadyApplied.length, pages: [], alreadyApplied };

    const changes = [];
    const revisionsToInsert = [];
    const applied = [];
    const now = new Date().toISOString();
    for (const { item, page, sourceRows, state } of preflight) {
      const baseVersion = Number(page.maxRevisionVersion || 0);
      const archivedSources = sourceRows.map((source) => ({ eventId: source.eventId, description: source.description,
        sourceHash: editorialSourceHash(source.description), usedAsEditorialContent: false }));
      const content = {
        ...(page.content && typeof page.content === 'object' && !Array.isArray(page.content) ? page.content : {}),
        sourceArchive: {
          ...(page.content?.sourceArchive && typeof page.content.sourceArchive === 'object' ? page.content.sourceArchive : {}),
          originalArchived: true,
          usedAsEditorialContent: false,
          archivedAt: now,
          sources: [...(Array.isArray(page.content?.sourceArchive?.sources) ? page.content.sourceArchive.sources : []), ...archivedSources],
        },
        sections: [
          { id: 'about', kind: 'about', title: 'О событии', body: item.activeEditorialText.trim(), items: [] },
          { id: 'practical-info', kind: 'practical-info', title: 'Практическая информация', body: item.practicalInformation || '', items: [] },
        ],
        activeEditorialText: {
          status: 'ACTIVE_EDITORIAL_REWRITE', field: 'sections', originalArchived: true,
          batch: batch.batchId || batch.packageId || batch.sourcePackage || 'editorial-import',
          jobId: item.jobId ?? null, sourceHash: item.sourceHash,
          qualityScore: item.qualityScore ?? null, qualityScoreBreakdown: item.qualityScoreBreakdown ?? null,
          uniquenessScore: item.uniquenessScore ?? null,
          uniquenessMethod: item.uniquenessScore == null ? null : 'normalized-token-4gram-jaccard-v1',
          model: item.model ?? null, promptVersion: item.promptVersion ?? null,
          authorPromptVersion: item.authorPromptVersion ?? null,
          editorPromptVersion: item.editorPromptVersion ?? null,
          attempts: item.attempts ?? null, reviewDecision: item.reviewDecision ?? null,
          factExtraction: item.factExtraction ?? {}, sourceReferences: item.sourceReferences ?? [],
          rulesVersion: batch.rulesVersion || 'eventpage-editorial-v1', rewrittenAt: now,
        },
      };
      const oldRevisionContent = pageSnapshot(page);
      const activeRevisionContent = pageSnapshot({ ...page, content });
      const batchLabel = batch.packageId || batch.sourcePackage || 'batch';
      const archiveState = { ...state, sourceDescriptions: archivedSources.map(({ eventId, sourceHash, usedAsEditorialContent }) => ({ eventId, sourceHash, usedAsEditorialContent })) };
      const activeState = { ...state, effectiveSourceHash: item.sourceHash, importedEventIds: item.sourceEventIds || [item.eventId] };
      changes.push({ eventPageId: page.id, content });
      revisionsToInsert.push(
        { id: randomUUID(), eventPageId: page.id, version: baseVersion + 1, content: oldRevisionContent, sourceSnapshot: archiveState,
          changeNote: `Архив исходника перед редакционным импортом (${batchLabel}).`, createdBy: actorId },
        { id: randomUUID(), eventPageId: page.id, version: baseVersion + 2, content: activeRevisionContent, sourceSnapshot: activeState,
          changeNote: `Импорт редакционного текста без изменения URL, связей и индексации (${batchLabel}).`, createdBy: actorId },
      );
      applied.push({ eventPageId: page.id, slug: item.slug, sourceEventIds: item.sourceEventIds || [item.eventId], activeRevisionCreated: true });
    }
    const updated = await query(`UPDATE "EventPage" page SET content = changes.content, "updatedAt" = now()
      FROM jsonb_to_recordset($1::jsonb) AS changes("eventPageId" text, content jsonb)
      WHERE page.id = changes."eventPageId" RETURNING page.id`, [JSON.stringify(changes)]);
    if (updated.rowCount !== changes.length) throw new Error(`Content-only update count mismatch: ${updated.rowCount}/${changes.length}`);
    await query(`INSERT INTO "EventPageRevision" (id, "eventPageId", version, content, "sourceSnapshot", "changeNote", "createdBy")
      SELECT id, "eventPageId", version, content, "sourceSnapshot", "changeNote", "createdBy"
      FROM jsonb_to_recordset($1::jsonb) AS revision(id text, "eventPageId" text, version int, content jsonb,
        "sourceSnapshot" jsonb, "changeNote" text, "createdBy" text)`, [JSON.stringify(revisionsToInsert)]);
    return { ok: true, dryRun: false, checked: preflight.length + alreadyApplied.length, written: applied.length, idempotent: alreadyApplied.length, pages: applied, alreadyApplied };
  });
}

/** Persist non-approved editorial review state in the existing private EventPage JSON. */
export async function recordAdminEventPageEditorialOutcome(db, outcome, batchId, { dryRun = false } = {}) {
  if (!outcome || typeof outcome !== 'object' || !outcome.eventPageId || !outcome.jobId
    || !outcome.slug || !outcome.sourceHash || !batchId) throw new Error('Editorial outcome is missing its page/job/source identity');
  if (!['PENDING', 'NEEDS_REVIEW', 'REJECTED'].includes(outcome.status)) throw new Error('Invalid editorial outcome status');
  if (!Number.isInteger(outcome.attempts) || outcome.attempts < 1 || outcome.attempts > 3) throw new Error('Editorial outcome attempts must be between 1 and 3');
  if (JSON.stringify(outcome).length > 25_000) throw new Error('Editorial outcome exceeds 25 KB');

  return db.transaction(async ({ query }) => {
    await query(dryRun
      ? 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE, READ ONLY'
      : 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
    const result = await query(`
      SELECT page.id, page.slug, page.status, page."isIndexable", page."publishedAt", page.content,
        COALESCE((SELECT jsonb_agg(link."eventId" ORDER BY link.position, link."eventId")
          FROM "EventPageEvent" link WHERE link."eventPageId"=page.id), '[]'::jsonb) AS "linkedEventIds",
        COALESCE((SELECT jsonb_agg(jsonb_build_object('eventId', event.id,
          'description', COALESCE(NULLIF(BTRIM(override.description), ''), event.description)) ORDER BY event.id)
          FROM "EventPageEvent" link JOIN "Event" event ON event.id=link."eventId"
          LEFT JOIN "EventOverride" override ON override."eventId"=event.id
          WHERE link."eventPageId"=page.id), '[]'::jsonb) AS "effectiveSources"
      FROM "EventPage" page WHERE page.id=$1
      ${dryRun ? '' : 'FOR UPDATE'}
    `, [outcome.eventPageId]);
    const page = result.rows[0];
    if (!page) throw new Error(`EventPage not found: ${outcome.eventPageId}`);
    if (page.slug !== outcome.slug.replace(/^\/events\//u, '')) throw new Error('EventPage/slug mismatch for editorial outcome');
    if (page.status !== 'DRAFT' || page.isIndexable !== false || page.publishedAt != null) throw new Error('Only private DRAFT/noindex pages can receive editorial outcomes');
    const expectedIds = [...(outcome.sourceEventIds || [])].sort();
    const actualIds = [...(page.linkedEventIds || [])].sort();
    if (!expectedIds.length || expectedIds.length !== actualIds.length || expectedIds.some((id, index) => id !== actualIds[index])) {
      throw new Error('EventPage ↔ Event ID relation changed for editorial outcome');
    }
    const sources = (page.effectiveSources || []).filter((source) => typeof source.description === 'string' && source.description.trim());
    const sourceHashes = [...new Set(sources.map((source) => editorialSourceHash(source.description)))];
    if (!sources.length || sourceHashes.length !== 1 || sourceHashes[0] !== outcome.sourceHash) throw new Error('Effective source changed or conflicts for editorial outcome');
    const content = page.content && typeof page.content === 'object' && !Array.isArray(page.content) ? page.content : {};
    const active = content.activeEditorialText;
    if (active?.status === 'ACTIVE_EDITORIAL_REWRITE') throw new Error('Page already has an active editorial rewrite');
    const previous = content.lastEditorialReview;
    if (previous?.jobId === outcome.jobId && previous?.sourceHash === outcome.sourceHash) {
      return { ok: true, dryRun, reviewed: false, idempotent: true, eventPageId: page.id, jobId: outcome.jobId };
    }
    const nextContent = { ...content, lastEditorialReview: { ...outcome, batchId, updatedAt: new Date().toISOString() } };
    if (dryRun) return { ok: true, dryRun: true, reviewed: false, idempotent: false, eventPageId: page.id, jobId: outcome.jobId };
    await query('UPDATE "EventPage" SET content=$2::jsonb, "updatedAt"=now() WHERE id=$1', [page.id, JSON.stringify(nextContent)]);
    return { ok: true, dryRun: false, reviewed: true, idempotent: false, eventPageId: page.id, jobId: outcome.jobId };
  });
}

async function readPage(query, id) {
  const pageResult = await query(`
    SELECT id, slug, title, summary, "heroImageUrl", content, "seoH1", "seoTitle", "seoDescription",
      "canonicalPath", status, "isIndexable", "publishedAt", "tourGroupId", "createdAt", "updatedAt"
    FROM "EventPage" WHERE id = $1
  `, [id]);
  if (!pageResult.rows[0]) return null;
  const tourGroupResult = pageResult.rows[0].tourGroupId
    ? await query(`SELECT id, title FROM "EventTourGroup" WHERE id = $1`, [pageResult.rows[0].tourGroupId])
    : { rows: [] };
  const events = await query(`
      SELECT link.id, link."eventId", link.position, link.role, link."sourceSnapshot", link."createdAt",
        event.title AS "eventTitle", event.slug AS "eventSlug", event.kind AS "eventKind",
        event."primaryCityId", city.title AS "cityTitle", event."venueId",
        venue.title AS "venueTitle", venue.address AS "venueAddress", supplier.title AS "supplierTitle",
        COALESCE(source_data.sources, '[]'::jsonb) AS sources
      FROM "EventPageEvent" link
      JOIN "Event" event ON event.id = link."eventId"
      LEFT JOIN "City" city ON city.id = event."primaryCityId"
      LEFT JOIN "Venue" venue ON venue.id = event."venueId"
      LEFT JOIN "Supplier" supplier ON supplier.id = COALESCE(event."supplierId", (
        SELECT supplier_event."supplierId" FROM "SupplierEvent" supplier_event
        WHERE supplier_event."eventId" = event.id AND supplier_event."isActive" IS TRUE
        ORDER BY supplier_event."isPrimary" DESC, supplier_event."createdAt" ASC LIMIT 1
      ))
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
          'code', source.code, 'name', source.name,
          'externalId', source_link."externalId", 'metaExternalId', source_link."metaExternalId",
          'sourceUrl', source_link."sourceUrl"
        ) ORDER BY source.code, source_link."externalId") AS sources
        FROM "EventSourceLink" source_link JOIN "Source" source ON source.id = source_link."sourceId"
        WHERE source_link."eventId" = event.id
      ) source_data ON true
      WHERE link."eventPageId" = $1 ORDER BY link.position, link."createdAt"
    `, [id]);
  const reviewCandidates = await query(`
    SELECT DISTINCT candidate_event.id AS "eventId", candidate_event.title AS "eventTitle",
      candidate_event.slug AS "eventSlug", city.title AS "cityTitle",
      venue.title AS "venueTitle", venue.address AS "venueAddress",
      supplier.title AS "supplierTitle", candidate_page.id AS "pageId",
      candidate_page.slug AS "pageSlug", candidate_page.title AS "pageTitle",
      source.code AS "sourceCode", source.name AS "sourceName",
      candidate_link."externalId" AS "externalId", candidate_link."metaExternalId" AS "metaExternalId",
      ((SELECT count(*) FROM "EventPageEvent" owned WHERE owned."eventPageId" = candidate_page.id) > 1
        OR candidate_page.status = 'DRAFT' AND candidate_page."publishedAt" IS NULL
          AND candidate_page."isIndexable" IS FALSE AND candidate_page.summary IS NULL
          AND candidate_page.content = '{"sections":[]}'::jsonb
          AND (SELECT count(*) FROM "EventPageRevision" revision WHERE revision."eventPageId" = candidate_page.id) = 1
          AND (SELECT count(*) FROM "EventPageRoute" route WHERE route."eventPageId" = candidate_page.id) = 1
          AND EXISTS (SELECT 1 FROM "EventPageRoute" route WHERE route."eventPageId" = candidate_page.id
            AND route.kind = 'CANDIDATE' AND route.source = 'event-page-draft'
            AND route.path = '/events/' || candidate_page.slug)
      ) AS "canMove"
    FROM "EventPageEvent" current_link
    JOIN "Event" current_event ON current_event.id = current_link."eventId"
    JOIN "EventSourceLink" current_source_link ON current_source_link."eventId" = current_event.id
    JOIN "Source" source ON source.id = current_source_link."sourceId"
    JOIN "EventSourceLink" candidate_link ON candidate_link."sourceId" = current_source_link."sourceId"
      AND trim(candidate_link."metaExternalId") = trim(current_source_link."metaExternalId")
      AND candidate_link."eventId" <> current_event.id
    JOIN "Event" candidate_event ON candidate_event.id = candidate_link."eventId"
      AND candidate_event."primaryCityId" = current_event."primaryCityId"
    JOIN "EventPageEvent" candidate_event_link ON candidate_event_link."eventId" = candidate_event.id
    JOIN "EventPage" candidate_page ON candidate_page.id = candidate_event_link."eventPageId"
    LEFT JOIN "City" city ON city.id = candidate_event."primaryCityId"
    LEFT JOIN "Venue" venue ON venue.id = candidate_event."venueId"
    LEFT JOIN "Supplier" supplier ON supplier.id = COALESCE(candidate_event."supplierId", (
      SELECT supplier_event."supplierId" FROM "SupplierEvent" supplier_event
      WHERE supplier_event."eventId" = candidate_event.id AND supplier_event."isActive" IS TRUE
      ORDER BY supplier_event."isPrimary" DESC, supplier_event."createdAt" ASC LIMIT 1
    ))
    WHERE current_link."eventPageId" = $1 AND candidate_page.id <> $1
      AND upper(source.code::text) = 'TICKETSCLOUD'
      AND NULLIF(trim(current_source_link."metaExternalId"), '') IS NOT NULL
    ORDER BY candidate_page.title, candidate_event.title, candidate_event.id
    LIMIT 100
  `, [id]);
  const routes = await query(`SELECT id, path, kind, source, "createdAt" FROM "EventPageRoute" WHERE "eventPageId" = $1 ORDER BY "createdAt"`, [id]);
  const revisions = await query(`SELECT id, version, content, "sourceSnapshot", "changeNote", "createdBy", "createdAt" FROM "EventPageRevision" WHERE "eventPageId" = $1 ORDER BY version DESC`, [id]);
  const seoStatusHistory = await query(`
    SELECT id, "eventPageId", "previousSeoStatus", "newSeoStatus", reason,
      "hasActiveSaleableSessions", "hasActiveSaleableProduct", "recalculatedAt", "algorithmVersion"
    FROM "EventPageSeoStatusHistory"
    WHERE "eventPageId" = $1
    ORDER BY "recalculatedAt" DESC, id DESC
  `, [id]);
  return {
    ...pageResult.rows[0],
    tourGroup: tourGroupResult.rows[0] || null,
    events: events.rows,
    reviewCandidates: reviewCandidates.rows,
    routes: routes.rows,
    revisions: revisions.rows,
    seoStatusHistory: seoStatusHistory.rows,
  };
}

export async function listAdminEventTourGroups(db) {
  const result = await db.query(`
    SELECT group_row.id, group_row.title, count(page.id)::int AS "pageCount",
      count(page.id) FILTER (WHERE page.status = 'READY' AND page."publishedAt" IS NOT NULL)::int AS "publishedPageCount"
    FROM "EventTourGroup" group_row
    LEFT JOIN "EventPage" page ON page."tourGroupId" = group_row.id
    GROUP BY group_row.id, group_row.title
    ORDER BY lower(group_row.title), group_row.id
  `);
  return result.rows;
}

export async function createAdminEventTourGroup(db, payload) {
  const title = requiredText(payload?.title, 'title', 160);
  const id = randomUUID();
  const result = await db.query(`
    INSERT INTO "EventTourGroup" (id, title, "updatedAt") VALUES ($1, $2, now())
    RETURNING id, title, 0::int AS "pageCount", 0::int AS "publishedPageCount"
  `, [id, title]);
  return result.rows[0];
}

/** Assign one local EventPage to a confirmed tour group; never merges pages or Events. */
export async function assignAdminEventPageTourGroup(db, pageId, rawTourGroupId) {
  const tourGroupId = rawTourGroupId == null || rawTourGroupId === ''
    ? null
    : requiredText(rawTourGroupId, 'tourGroupId', 100);
  return db.transaction(async ({ query }) => {
    const pageResult = await query(`SELECT id, "tourGroupId" FROM "EventPage" WHERE id = $1 FOR UPDATE`, [pageId]);
    const page = pageResult.rows[0];
    if (!page) return null;
    if (tourGroupId) {
      const group = await query(`SELECT id FROM "EventTourGroup" WHERE id = $1 FOR UPDATE`, [tourGroupId]);
      if (!group.rows[0]) throw new Error('Tour group not found');
      const cities = await query(`
        SELECT DISTINCT event."primaryCityId" AS "cityId"
        FROM "EventPageEvent" link JOIN "Event" event ON event.id = link."eventId"
        WHERE link."eventPageId" = $1
      `, [pageId]);
      if (cities.rows.length !== 1 || !cities.rows[0].cityId) {
        throw new Error('A tour group can contain only local EventPages with exactly one known city');
      }
      const duplicateCity = await query(`
        SELECT other_page.id
        FROM "EventPage" other_page
        JOIN "EventPageEvent" other_link ON other_link."eventPageId" = other_page.id
        JOIN "Event" other_event ON other_event.id = other_link."eventId"
        WHERE other_page."tourGroupId" = $1 AND other_page.id <> $2
          AND other_event."primaryCityId" = $3
        LIMIT 1
      `, [tourGroupId, pageId, cities.rows[0].cityId]);
      if (duplicateCity.rows[0]) throw new Error('This tour group already has an EventPage for this city');
    }
    if (page.tourGroupId === tourGroupId) return readPage(query, pageId);
    await query(`UPDATE "EventPage" SET "tourGroupId" = $2, "updatedAt" = now() WHERE id = $1`, [pageId, tourGroupId]);
    const sourceState = await currentSourceState(query, pageId);
    await appendPageRevision(query, pageId, { ...page, tourGroupId }, {
      changeNote: tourGroupId ? 'Изменена связь с гастрольной группой' : 'Страница исключена из гастрольной группы',
      sourceState,
    });
    return readPage(query, pageId);
  });
}

export async function getAdminEventPage(db, id) {
  return readPage((text, params) => db.query(text, params), id);
}

export async function findAdminEventPageByEvent(db, eventId) {
  const result = await db.query(`
    SELECT page.id FROM "EventPage" page
    JOIN "EventPageEvent" link ON link."eventPageId" = page.id
    WHERE link."eventId" = $1
  `, [eventId]);
  return result.rows[0] ? getAdminEventPage(db, result.rows[0].id) : null;
}

/** Search source Events for an editor to explicitly attach to a durable EventPage. */
export async function searchAdminEventPageEventCandidates(db, rawQuery) {
  const search = String(rawQuery || '').trim().replace(/\s+/gu, ' ');
  if (search.length < 2) return [];
  const result = await db.query(`
    SELECT event.id, event.title, event.slug, event.kind, event.status,
      city.title AS "cityTitle", venue.title AS "venueTitle", venue.address AS "venueAddress",
      supplier.title AS "supplierTitle",
      COALESCE(source_data.sources, '[]'::jsonb) AS sources,
      linked_page.id AS "linkedPageId", linked_page.slug AS "linkedPageSlug",
      linked_page.title AS "linkedPageTitle", linked_page.status AS "linkedPageStatus",
      COALESCE(linked_page."canMoveFromDraftShell", false) AS "linkedPageCanMoveFromDraftShell",
      COALESCE(linked_page."eventCount", 0) > 1
        OR COALESCE(linked_page."canMoveFromDraftShell", false) AS "linkedPageCanMove"
    FROM "Event" event
    LEFT JOIN "City" city ON city.id = event."primaryCityId"
    LEFT JOIN "Venue" venue ON venue.id = event."venueId"
    LEFT JOIN "Supplier" supplier ON supplier.id = COALESCE(event."supplierId", (
      SELECT supplier_event."supplierId" FROM "SupplierEvent" supplier_event
      WHERE supplier_event."eventId" = event.id AND supplier_event."isActive" IS TRUE
      ORDER BY supplier_event."isPrimary" DESC, supplier_event."createdAt" ASC LIMIT 1
    ))
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'code', source.code, 'name', source.name,
        'externalId', source_link."externalId", 'metaExternalId', source_link."metaExternalId",
        'sourceUrl', source_link."sourceUrl"
      ) ORDER BY source.code, source_link."externalId") AS sources
      FROM "EventSourceLink" source_link JOIN "Source" source ON source.id = source_link."sourceId"
      WHERE source_link."eventId" = event.id
    ) source_data ON true
    LEFT JOIN LATERAL (
      SELECT page.id, page.slug, page.title, page.status,
        (SELECT count(*) FROM "EventPageEvent" owned WHERE owned."eventPageId" = page.id) AS "eventCount",
        (
          page.status = 'DRAFT' AND page."publishedAt" IS NULL AND page."isIndexable" IS FALSE
          AND page.summary IS NULL AND page.content = '{"sections":[]}'::jsonb
          AND (SELECT count(*) FROM "EventPageEvent" owned WHERE owned."eventPageId" = page.id) = 1
          AND (SELECT count(*) FROM "EventPageRevision" revision WHERE revision."eventPageId" = page.id) = 1
          AND (SELECT count(*) FROM "EventPageRoute" route WHERE route."eventPageId" = page.id) = 1
          AND EXISTS (
            SELECT 1 FROM "EventPageRoute" route
            WHERE route."eventPageId" = page.id AND route.kind = 'CANDIDATE'
              AND route.source = 'event-page-draft' AND route.path = '/events/' || page.slug
          )
        ) AS "canMoveFromDraftShell"
      FROM "EventPageEvent" page_event JOIN "EventPage" page ON page.id = page_event."eventPageId"
      WHERE page_event."eventId" = event.id
      LIMIT 1
    ) linked_page ON true
    WHERE upper(event.status::text) <> 'HIDDEN'
      AND (
        event.title ILIKE $1 OR city.title ILIKE $1 OR venue.title ILIKE $1
        OR venue.address ILIKE $1 OR supplier.title ILIKE $1
        OR EXISTS (
          SELECT 1 FROM "EventSourceLink" source_link
          WHERE source_link."eventId" = event.id AND source_link."externalId" ILIKE $1
        )
      )
    ORDER BY (lower(event.title) = lower($2)) DESC, event."updatedAt" DESC, event.id
    LIMIT 30
  `, [`%${search}%`, search]);
  return result.rows;
}

/** Public content is activated explicitly; READY drafts remain private until publishedAt is set. */
export async function readPublishedEventPageForEvent(db, eventId) {
  try {
    const result = await db.query(`
      SELECT page.slug, page.title, page.summary, page."heroImageUrl", page.content, page."seoH1",
        page."seoTitle", page."seoDescription", page."canonicalPath",
        page."isIndexable", page."publishedAt"
      FROM "EventPage" page
      JOIN "EventPageEvent" link ON link."eventPageId" = page.id
      WHERE link."eventId" = $1 AND page.status = 'READY' AND page."publishedAt" IS NOT NULL
      LIMIT 1
    `, [eventId]);
    const page = result.rows[0];
    if (!page) return null;
    const content = page.content && typeof page.content === 'object' && !Array.isArray(page.content)
      ? { ...page.content }
      : {};
    delete content.lastEditorialReview;
    return { ...page, content };
  } catch (error) {
    // Keep old production databases and public event pages working before migration rollout.
    if (error?.code === '42P01' || error?.cause?.code === '42P01') return null;
    throw error;
  }
}

/** Resolve only the stable public identity. Draft copy itself is never returned here. */
export async function readPublicEventPageRouteBySlug(db, slug) {
  return readPublicEventPageRouteBySlugInternal(db, slug, new Set());
}

async function readPublicEventPageRouteBySlugInternal(db, slug, visitedSlugs) {
  const key = String(slug || '').trim().toLowerCase();
  if (!key) return null;
  if (visitedSlugs.has(key)) return null;
  visitedSlugs.add(key);
  try {
    // EventPage consolidation keeps old paths as historical aliases on the
    // surviving page. Serve the target PDP at the old path with its canonical
    // URL; this preserves old links without making empty source shells 404.
    const historicalAlias = await db.query(`
      SELECT target.slug
      FROM "EventPageRoute" route
      JOIN "EventPage" target ON target.id = route."eventPageId"
      WHERE lower(route.path) = $1
        AND route.kind = 'HISTORICAL'
        AND route.source LIKE 'eventpage-merge:%'
        AND lower(target.slug) <> $2
        AND EXISTS (SELECT 1 FROM "EventPageEvent" link WHERE link."eventPageId" = target.id)
      LIMIT 1
    `, [`/events/${key}`, key]);
    if (historicalAlias.rows[0]?.slug) {
      const target = await readPublicEventPageRouteBySlugInternal(db, historicalAlias.rows[0].slug, visitedSlugs);
      return target ? { ...target, historicalAlias: true } : null;
    }
    const result = await db.query(`
      SELECT page.id, page.slug, page.status, page."isIndexable", page."publishedAt", page."heroImageUrl",
        ARRAY(
          SELECT link."eventId" FROM "EventPageEvent" link
          WHERE link."eventPageId" = page.id
          ORDER BY link.position ASC, link."createdAt" ASC
        ) AS "eventIds",
        (
          SELECT link."eventId"
          FROM "EventPageEvent" link
          JOIN "Event" event ON event.id = link."eventId"
          WHERE link."eventPageId" = page.id
            AND upper(coalesce(event.status::text, '')) <> 'HIDDEN'
          ORDER BY link.position ASC, link."createdAt" ASC
          LIMIT 1
        ) AS "publicEventId",
        (
          SELECT event.status
          FROM "EventPageEvent" link
          JOIN "Event" event ON event.id = link."eventId"
          WHERE link."eventPageId" = page.id
            AND upper(coalesce(event.status::text, '')) <> 'HIDDEN'
          ORDER BY link.position ASC, link."createdAt" ASC
          LIMIT 1
        ) AS "eventStatus"
      FROM "EventPage" page
      WHERE lower(page.slug) = $1
        AND EXISTS (SELECT 1 FROM "EventPageEvent" link WHERE link."eventPageId" = page.id)
      LIMIT 1
    `, [key]);
    const row = result.rows[0];
    if (!row) return null;
    const eventIds = Array.isArray(row.eventIds) ? row.eventIds : [];
    const published = row.status === 'READY' && row.publishedAt != null;
    if (!row.publicEventId) return null;
    return {
      id: row.id,
      slug: row.slug,
      eventId: row.publicEventId,
      eventIds,
      status: row.status,
      published,
      isIndexable: published && row.isIndexable === true,
      heroImageUrl: row.heroImageUrl || null,
      historicalAlias: false,
    };
  } catch (error) {
    // Rolling deploys may hit a catalog database before EventPage migration.
    if (error?.code === '42P01' || error?.cause?.code === '42P01') return null;
    throw error;
  }
}

/**
 * Consolidate recurring listings into one local EventPage while keeping every
 * former route as a canonical alias and retaining source revisions. The caller
 * supplies exact page IDs after editorial identity review; this method checks
 * city and venue consistency before moving anything.
 */
export async function mergeAdminEventPages(db, targetPageId, rawSourcePageIds, rawMergeGroupKey, actorId = null, review = null) {
  const targetId = requiredText(targetPageId, 'targetPageId', 100);
  const mergeGroupKey = requiredText(rawMergeGroupKey, 'mergeGroupKey', 64).toLowerCase();
  if (!Array.isArray(rawSourcePageIds)) throw new Error('sourcePageIds must be an array');
  const sourceIds = [...new Set(rawSourcePageIds.map((id) => requiredText(id, 'sourcePageId', 100)))];
  if (!sourceIds.length || sourceIds.length > MAX_EVENT_PAGE_MERGE_SOURCES) {
    throw new Error(`sourcePageIds must contain 1-${MAX_EVENT_PAGE_MERGE_SOURCES} unique IDs`);
  }
  if (sourceIds.includes(targetId)) throw new Error('targetPageId cannot also be a source page');
  const requestedIds = [targetId, ...sourceIds].sort();
  const reviewPageIds = Array.isArray(review?.pageIds)
    ? [...new Set(review.pageIds.map((id) => requiredText(id, 'review.pageId', 100)))].sort()
    : [];
  const reviewEventIds = Array.isArray(review?.eventIds)
    ? [...new Set(review.eventIds.map((id) => requiredText(id, 'review.eventId', 120)))].sort()
    : [];
  const isExactReviewedMerge = review?.reviewed === true
    && review?.targetPageId === targetId
    && review?.mergeGroupKey === mergeGroupKey
    && typeof review?.rationale === 'string'
    && review.rationale.trim().length >= 20
    && reviewPageIds.length === requestedIds.length
    && reviewPageIds.every((id, index) => id === requestedIds[index])
    && typeof review?.cityId === 'string'
    && ['same-id', 'same-title', 'explicit-aliases'].includes(review?.venuePolicy?.type);
  if (mergeGroupKey !== 'zooteatr-reptilii' && !isExactReviewedMerge) {
    throw new Error('Non-Zoo EventPage merges require an exact reviewed page, event, city and venue manifest');
  }

  return db.transaction(async ({ query }) => {
    const lockedPages = await query(`
      SELECT id, slug, title, summary, "heroImageUrl", content, "seoH1", "seoTitle", "seoDescription",
        "canonicalPath", status, "isIndexable", "publishedAt", "tourGroupId"
      FROM "EventPage" WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE
    `, [requestedIds]);
    if (lockedPages.rows.length !== requestedIds.length) throw new Error('One or more EventPages were not found');
    const target = lockedPages.rows.find((page) => page.id === targetId);
    const sources = sourceIds.map((id) => lockedPages.rows.find((page) => page.id === id));
    if (!target || sources.some((page) => !page)) throw new Error('EventPage merge target or source is missing');

    const allLinks = await query(`
      SELECT link.id, link."eventPageId", link."eventId", link.position, link.role,
        event.title AS "eventTitle", event."primaryCityId" AS "cityId", city.title AS "cityTitle", event."venueId",
        venue.title AS "venueTitle", venue.address AS "venueAddress"
      FROM "EventPageEvent" link
      JOIN "Event" event ON event.id = link."eventId"
      LEFT JOIN "City" city ON city.id = event."primaryCityId"
      LEFT JOIN "Venue" venue ON venue.id = event."venueId"
      WHERE link."eventPageId" = ANY($1::text[])
      ORDER BY link."eventPageId", link.position, link."createdAt"
      FOR UPDATE OF link
    `, [requestedIds]);
    if (!allLinks.rows.some((link) => link.eventPageId === targetId)) throw new Error('Target EventPage must already have at least one Event');
    const cityIds = new Set(allLinks.rows.map((link) => String(link.cityId || '')).filter(Boolean));
    const normalizeCity = (value) => String(value || '').toLocaleLowerCase('ru').replace(/ё/gu, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const cityNames = new Set(allLinks.rows.map((link) => normalizeCity(link.cityTitle)).filter(Boolean));
    const reviewedCityName = normalizeCity(review?.cityName);
    const venueIds = new Set(allLinks.rows.map((link) => String(link.venueId || '')).filter(Boolean));
    const reviewedCityMatches = isExactReviewedMerge && cityNames.size === 1 && cityNames.has(reviewedCityName);
    if ((cityIds.size !== 1 && !reviewedCityMatches) || venueIds.size !== 1 || allLinks.rows.some((link) => !link.cityId || !link.cityTitle || !link.venueId)) {
      if (!isExactReviewedMerge || (cityIds.size !== 1 && !reviewedCityMatches) || allLinks.rows.some((link) => !link.cityId || !link.cityTitle || !link.venueId)) {
        throw new Error('Merged EventPages must all belong to the same known city and venue');
      }
    }
    if (isExactReviewedMerge) {
      if (!reviewedCityMatches || (cityIds.size === 1 && !cityIds.has(review.cityId))) throw new Error('Reviewed merge city no longer matches live Event links');
      const actualEventIds = allLinks.rows.map((link) => String(link.eventId)).sort();
      if (actualEventIds.length !== reviewEventIds.length || actualEventIds.some((id, index) => id !== reviewEventIds[index])) {
        throw new Error('Reviewed merge Event IDs no longer match live EventPage links');
      }
      const actualVenueIds = [...venueIds].sort();
      const expectedVenueIds = Array.isArray(review.venueIds) ? [...new Set(review.venueIds.map(String))].sort() : [];
      if (!expectedVenueIds.length || actualVenueIds.length !== expectedVenueIds.length || actualVenueIds.some((id, index) => id !== expectedVenueIds[index])) {
        throw new Error('Reviewed merge venue IDs no longer match the approved venue set');
      }
      const normalizeIdentity = (value) => String(value || '').toLocaleLowerCase('ru').replace(/ё/gu, 'е').replace(/[^\p{L}\p{N}]+/gu, '');
      if (review.venuePolicy.type === 'same-id' && venueIds.size !== 1) throw new Error('Reviewed same-id venue group has multiple venue IDs');
      if (review.venuePolicy.type === 'same-title') {
        const expectedTitle = normalizeIdentity(review.venuePolicy.expectedTitle);
        if (!expectedTitle || allLinks.rows.some((link) => normalizeIdentity(link.venueTitle) !== expectedTitle)) {
          throw new Error('Reviewed venue title no longer matches the approved identity');
        }
      }
      if (review.venuePolicy.type === 'explicit-aliases') {
        const allowedNames = new Set((review.venuePolicy.allowedNames || []).map(normalizeIdentity));
        const postalCode = String(review.venuePolicy.requiredPostalCode || '').trim();
        if (!allowedNames.size || allLinks.rows.some((link) => !allowedNames.has(normalizeIdentity(link.venueTitle)))) {
          throw new Error('Reviewed venue name is outside the approved alias list');
        }
        if (postalCode && allLinks.rows.some((link) => !String(link.venueAddress || '').includes(postalCode))) {
          throw new Error('Reviewed venue address no longer matches the approved postal code');
        }
      }
      if (lockedPages.rows.some((page) => page.status !== 'DRAFT' || page.isIndexable !== false || page.publishedAt != null)) {
        throw new Error('Reviewed merge accepts only unpublished, non-indexable drafts');
      }
    }
    if (mergeGroupKey === 'zooteatr-reptilii' && allLinks.rows.some((link) => !/^зоотеатр\s+рептилий(?=\s|$)/iu.test(String(link.eventTitle || '').trim()))) {
      throw new Error('This merge operation is restricted to confirmed ZooTeatr reptile listings');
    }
    const eventIds = allLinks.rows.map((link) => String(link.eventId));
    if (new Set(eventIds).size !== eventIds.length) {
      throw new Error('The same Event is linked to more than one page in this merge; resolve duplicate links first');
    }
    const tourGroupIds = new Set(lockedPages.rows.map((page) => page.tourGroupId || null));
    if (tourGroupIds.size > 1) {
      throw new Error('Pages with different TourGroup assignments cannot be merged');
    }

    const existingOverrides = await query(`
      SELECT "eventId", "mergeGroupKey" FROM "EventOverride"
      WHERE "eventId" = ANY($1::text[])
    `, [eventIds]);
    if (existingOverrides.rows.some((row) => row.mergeGroupKey && row.mergeGroupKey !== mergeGroupKey)) {
      throw new Error('At least one Event already has a different mergeGroupKey');
    }
    const sourceSnapshots = new Map();
    for (const source of sources) sourceSnapshots.set(source.id, await currentSourceState(query, source.id));

    // Keep all former page paths (including candidate/historical aliases) on
    // the target and mark them as canonical aliases. Existing revisions and
    // source page content remain untouched as an archive.
    for (const source of sources) {
      const routeRows = await query(`
        SELECT id, path FROM "EventPageRoute" WHERE "eventPageId" = $1 FOR UPDATE
      `, [source.id]);
      const sourcePath = `/events/${source.slug}`;
      const paths = new Set([...routeRows.rows.map((route) => route.path), sourcePath]);
      for (const path of paths) {
        if (path === `/events/${target.slug}`) throw new Error('A source path conflicts with the target canonical path');
        const owner = await query(`SELECT id, "eventPageId" FROM "EventPageRoute" WHERE path = $1 FOR UPDATE`, [path]);
        if (owner.rows[0] && owner.rows[0].eventPageId !== source.id) {
          throw new Error(`Historical path is already owned by another EventPage: ${path}`);
        }
        if (owner.rows[0]) {
          await query(`
            UPDATE "EventPageRoute" SET "eventPageId" = $2, kind = 'HISTORICAL', source = $3
            WHERE id = $1
          `, [owner.rows[0].id, targetId, `eventpage-merge:${source.slug}`]);
        } else {
          await query(`
            INSERT INTO "EventPageRoute" (id, "eventPageId", path, kind, source)
            VALUES ($1, $2, $3, 'HISTORICAL', $4)
          `, [randomUUID(), targetId, path, `eventpage-merge:${source.slug}`]);
        }
      }
    }

    const nextPositionResult = await query(`
      SELECT COALESCE(MAX(position), -1) + 1 AS "nextPosition"
      FROM "EventPageEvent" WHERE "eventPageId" = $1
    `, [targetId]);
    let nextPosition = Number(nextPositionResult.rows[0]?.nextPosition) || 0;
    for (const link of allLinks.rows.filter((item) => item.eventPageId !== targetId)) {
      await query(`
        UPDATE "EventPageEvent"
        SET "eventPageId" = $2, position = $3, role = 'PURCHASE_OPTION'
        WHERE id = $1
      `, [link.id, targetId, nextPosition++]);
    }

    for (const eventId of eventIds) {
      await query(`
        INSERT INTO "EventOverride" (id, "eventId", "mergeGroupKey", "updatedAt")
        VALUES ($1, $2, $3, now())
        ON CONFLICT ("eventId") DO UPDATE SET "mergeGroupKey" = EXCLUDED."mergeGroupKey", "updatedAt" = now()
      `, [randomUUID(), eventId, mergeGroupKey]);
    }

    for (const source of sources) {
      await query(`UPDATE "EventPage" SET "updatedAt" = now() WHERE id = $1`, [source.id]);
      await appendPageRevision(query, source.id, source, {
        changeNote: `Содержимое и история сохранены; связанные события объединены в ${target.slug}`,
        actorId,
        sourceState: {
          ...sourceSnapshots.get(source.id),
          mergeTarget: target.slug,
        },
      });
    }
    await query(`UPDATE "EventPage" SET "updatedAt" = now() WHERE id = $1`, [targetId]);
    const targetState = await currentSourceState(query, targetId);
    await appendPageRevision(query, targetId, target, {
      changeNote: `В одну EventPage объединено ${allLinks.rows.length} событий одного города и площадки`,
      actorId,
      sourceState: targetState,
    });

    return {
      target: await readPage(query, targetId),
      sourcePageIds: sourceIds,
      movedEventCount: allLinks.rows.filter((link) => link.eventPageId !== targetId).length,
      retainedRouteCount: await query(`SELECT count(*)::int AS count FROM "EventPageRoute" WHERE "eventPageId" = $1 AND source LIKE 'eventpage-merge:%'`, [targetId]).then((result) => result.rows[0]?.count || 0),
    };
  });
}

/**
 * Resolve verified Ticketscloud product siblings for a stable EventPage route.
 * A TC parent ID alone is insufficient: city, normalized product title,
 * matching organizer/seller identity, and a single linked page are required.
 * Event IDs explicitly moved to another page remain excluded from this group.
 */
export async function resolvePublicEventPageEventIds(db, eventPageId, directEventIds) {
  const directIds = [...new Set((directEventIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (!directIds.length || !eventPageId) return directIds;

  const directGroups = await db.query(`
    SELECT owned."eventId", event.title, event."primaryCityId" AS "cityId",
      tc_meta."sourceId", tc_meta."metaExternalId", tc_meta."externalId", tc_meta."metaCount",
      provider_identity."organizerId", provider_identity."sellerId"
    FROM "EventPageEvent" owned
    JOIN "Event" event ON event.id = owned."eventId"
    LEFT JOIN LATERAL (
      SELECT min(link."sourceId") AS "sourceId",
        min(trim(link."metaExternalId")) AS "metaExternalId",
        min(link."externalId") AS "externalId",
        count(DISTINCT trim(link."metaExternalId"))::int AS "metaCount"
      FROM "EventSourceLink" link
      JOIN "Source" source ON source.id = link."sourceId"
      WHERE link."eventId" = event.id
        AND upper(source.code::text) = 'TICKETSCLOUD'
        AND NULLIF(trim(link."metaExternalId"), '') IS NOT NULL
    ) tc_meta ON true
    LEFT JOIN LATERAL (
      SELECT record.payload->>'organizerId' AS "organizerId",
        record.payload #>> '{seller,id}' AS "sellerId"
      FROM "RawImportRecord" record
      WHERE record."sourceId" = tc_meta."sourceId"
        AND record."entityType" = 'event_provider_metadata'
        AND record."externalId" = tc_meta."externalId"
      LIMIT 1
    ) provider_identity ON true
    WHERE owned."eventPageId" = $1 AND owned."eventId" = ANY($2::text[])
  `, [eventPageId, directIds]);

  const groups = new Map();
  for (const row of directGroups.rows) {
    if (Number(row.metaCount) !== 1 || !row.sourceId || !row.metaExternalId || !row.organizerId || !row.sellerId) continue;
    const productKey = normalizeEventProductTitle(row.title);
    if (!productKey) continue;
    const cityId = row.cityId == null ? null : String(row.cityId);
    const sourceId = String(row.sourceId);
    const metaExternalId = String(row.metaExternalId);
    const organizerId = String(row.organizerId);
    const sellerId = String(row.sellerId);
    const key = JSON.stringify([sourceId, metaExternalId, cityId, productKey]);
    const group = groups.get(key) || { sourceId, metaExternalId, cityId, productKey, organizerId, sellerId, directIds: [], identityConflict: false };
    if (group.organizerId !== organizerId || group.sellerId !== sellerId) {
      group.identityConflict = true;
      groups.set(key, group);
      continue;
    }
    group.directIds.push(String(row.eventId));
    groups.set(key, group);
  }
  if (!groups.size) return directIds;

  const candidates = await db.query(`
    WITH product_groups AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(
        "groupKey" text, "sourceId" text, "metaExternalId" text, "cityId" text,
        "productKey" text, "organizerId" text, "sellerId" text
      )
    )
    SELECT groups."groupKey", event.id, event.title, event.status, event."venueId",
      page_link."eventPageId" AS "linkedPageId",
      provider_identity."organizerId", provider_identity."sellerId",
      EXISTS (
        SELECT 1 FROM "EventOffer" offer
        WHERE offer."eventId" = event.id AND offer.active IS NOT FALSE
      ) AND EXISTS (
        SELECT 1 FROM "EventSession" session
        WHERE session."eventId" = event.id AND session."isActive" IS NOT FALSE
          AND session."cancelledAt" IS NULL AND session."startsAt" >= now() - interval '15 minutes'
      ) AS "isSaleable"
    FROM product_groups groups
    JOIN "EventSourceLink" source_link ON source_link."sourceId" = groups."sourceId"
      AND trim(source_link."metaExternalId") = groups."metaExternalId"
    JOIN "Event" event ON event.id = source_link."eventId"
      AND event."primaryCityId" IS NOT DISTINCT FROM groups."cityId"
    LEFT JOIN "EventPageEvent" page_link ON page_link."eventId" = event.id
    LEFT JOIN LATERAL (
      SELECT record.payload->>'organizerId' AS "organizerId",
        record.payload #>> '{seller,id}' AS "sellerId"
      FROM "RawImportRecord" record
      WHERE record."sourceId" = source_link."sourceId"
        AND record."entityType" = 'event_provider_metadata'
        AND record."externalId" = source_link."externalId"
      LIMIT 1
    ) provider_identity ON true
    WHERE NULLIF(trim(source_link."metaExternalId"), '') IS NOT NULL
      AND upper(coalesce(event.status::text, '')) <> 'HIDDEN'
  `, [JSON.stringify([...groups.entries()].map(([groupKey, group]) => ({ groupKey, ...group })))]);

  const candidatesByGroup = new Map();
  for (const row of candidates.rows) {
    const groupKey = String(row.groupKey);
    const group = groups.get(groupKey);
    if (!group || normalizeEventProductTitle(row.title) !== group.productKey) continue;
    const entry = candidatesByGroup.get(groupKey) || {
      ids: new Set(), pages: new Set(), liveIdentities: new Set(), liveIdentityRows: 0, liveRows: 0,
      allIdentities: new Set(), allIdentityRows: 0, venues: new Set(), rows: 0,
    };
    entry.ids.add(String(row.id));
    entry.rows += 1;
    if (row.linkedPageId) entry.pages.add(String(row.linkedPageId));
    if (row.venueId) entry.venues.add(String(row.venueId));
    const organizerId = String(row.organizerId || '').trim();
    const sellerId = String(row.sellerId || '').trim();
    if (organizerId && sellerId) {
      entry.allIdentityRows += 1;
      entry.allIdentities.add(`${organizerId}:${sellerId}`);
    }
    if (row.isSaleable) {
      entry.liveRows += 1;
      if (organizerId && sellerId) {
        entry.liveIdentityRows += 1;
        entry.liveIdentities.add(`${organizerId}:${sellerId}`);
      }
    }
    candidatesByGroup.set(groupKey, entry);
  }

  const resultIds = new Set(directIds);
  for (const [groupKey, group] of groups) {
    if (group.identityConflict) continue;
    const entry = candidatesByGroup.get(groupKey);
    if (!entry || entry.pages.size !== 1 || !entry.pages.has(String(eventPageId))) continue;
    const identities = entry.liveRows ? entry.liveIdentities : entry.allIdentities;
    const identityRows = entry.liveRows ? entry.liveIdentityRows : entry.allIdentityRows;
    const rowCount = entry.liveRows || entry.rows;
    if (identityRows !== rowCount || identities.size !== 1) continue;
    if (!identities.has(`${group.organizerId}:${group.sellerId}`)) continue;
    for (const eventId of entry.ids) resultIds.add(eventId);
  }
  return [...resultIds];
}

/**
 * Ensure an EventPage for a currently saleable catalog Event.
 * Safe to call from provider sync: existing direct links stay untouched, while
 * one explicit Ticketscloud parent may add a same-city sibling to its page.
 * New standalone pages remain private candidates until editorial review.
 */
export async function ensureDraftEventPageForEvent(client, eventId, { skipEventAdvisoryLock = false } = {}) {
  if (!client || typeof client.query !== 'function') throw new Error('A PostgreSQL query client is required');
  if (!skipEventAdvisoryLock) {
    const lockKey = `event-page-event:${eventId}`;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);
  }
  const existing = await client.query(`
    SELECT page.id, page.slug
    FROM "EventPageEvent" link JOIN "EventPage" page ON page.id = link."eventPageId"
    WHERE link."eventId" = $1 LIMIT 1
  `, [eventId]);
  if (existing.rows[0]) {
    const linkedEvent = await client.query(`
      SELECT id, title, status, "primaryCityId", "venueId"
      FROM "Event" WHERE id = $1 LIMIT 1
    `, [eventId]);
    if (isHarryPotterNumberedCombo(linkedEvent.rows[0])) {
      if (await markHarryPotterComboForMerge(client, eventId)) {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`event-page-merge:${HARRY_POTTER_SPB_MERGE_KEY}`]);
        const consolidated = await consolidateHarryPotterDraftPages(client, eventId);
        if (consolidated) return { created: false, grouped: true, ...consolidated };
      }
    }
    return { created: false, ...existing.rows[0] };
  }

  const source = await client.query(`
    SELECT event.id, event.slug, event.title, event.status, event.kind,
      event.description, event."imageUrl", event."seoH1", event."seoTitle",
      event."seoDescription", event."primaryCityId", city.title AS "cityTitle",
      event."venueId", venue.title AS "venueTitle", venue.address AS "venueAddress", supplier.title AS "supplierTitle",
      event_override.title AS "overrideTitle",
      COALESCE(source_data.sources, '[]'::jsonb) AS sources
    FROM "Event" event
    LEFT JOIN "City" city ON city.id = event."primaryCityId"
    LEFT JOIN "Venue" venue ON venue.id = event."venueId"
    LEFT JOIN "EventOverride" event_override ON event_override."eventId" = event.id
    LEFT JOIN "Supplier" supplier ON supplier.id = COALESCE(event."supplierId", (
      SELECT supplier_event."supplierId" FROM "SupplierEvent" supplier_event
      WHERE supplier_event."eventId" = event.id AND supplier_event."isActive" IS TRUE
      ORDER BY supplier_event."isPrimary" DESC, supplier_event."createdAt" ASC LIMIT 1
    ))
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'code', source.code, 'name', source.name,
        'externalId', source_link."externalId", 'metaExternalId', source_link."metaExternalId",
        'sourceUrl', source_link."sourceUrl"
      ) ORDER BY source.code, source_link."externalId") AS sources
      FROM "EventSourceLink" source_link JOIN "Source" source ON source.id = source_link."sourceId"
      WHERE source_link."eventId" = event.id
    ) source_data ON true
    WHERE event.id = $1 LIMIT 1
  `, [eventId]);
  const event = source.rows[0];
  if (
    !event ||
    String(event.status || '').toUpperCase() === 'HIDDEN' ||
    String(event.id || '').toLowerCase().startsWith('evt_stub_')
  ) return null;

  const isHarryPotterCombo = isHarryPotterNumberedCombo(event);
  const availability = await client.query(`
    SELECT EXISTS (
      SELECT 1 FROM "EventOffer" offer
      WHERE offer."eventId" = $1 AND offer.active IS NOT FALSE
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
    ) AS available
    FROM "Event" event WHERE event.id = $1
  `, [eventId]);
  if (availability.rows[0]?.available !== true) return null;

  if (isHarryPotterCombo) {
    if (!(await markHarryPotterComboForMerge(client, eventId))) return null;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`event-page-merge:${HARRY_POTTER_SPB_MERGE_KEY}`]);
    const consolidated = await consolidateHarryPotterDraftPages(client, eventId);
    if (consolidated) return { created: false, grouped: true, ...consolidated };
    const existingGroupPage = await client.query(`
      SELECT 1
      FROM "EventPageEvent" page_link
      JOIN "Event" linked_event ON linked_event.id = page_link."eventId"
      JOIN "EventOverride" linked_override ON linked_override."eventId" = linked_event.id
      WHERE linked_override."mergeGroupKey" = $1
        AND linked_event."primaryCityId" = $2 AND linked_event."venueId" = $3
      LIMIT 1
    `, [HARRY_POTTER_SPB_MERGE_KEY, HARRY_POTTER_SPB_CITY_ID, HARRY_POTTER_SPB_VENUE_ID]);
    if (existingGroupPage.rows.length) return null;
  }

  // TC metaExternalId is an explicit parent/product identity. Group automatically
  // only inside the same city, and only when it currently points to exactly one
  // EventPage. Cross-city tour stops remain separate pages.
  const explicitGroup = await client.query(`
    SELECT source_link."sourceId", trim(source_link."metaExternalId") AS "metaExternalId"
    FROM "EventSourceLink" source_link
    JOIN "Source" source ON source.id = source_link."sourceId"
    WHERE source_link."eventId" = $1 AND upper(source.code::text) = 'TICKETSCLOUD'
      AND NULLIF(trim(source_link."metaExternalId"), '') IS NOT NULL
    GROUP BY source_link."sourceId", trim(source_link."metaExternalId")
    LIMIT 2
  `, [eventId]);
  if (explicitGroup.rows.length > 1) {
    return { created: false, reviewRequired: true, reason: 'AMBIGUOUS_PROVIDER_PRODUCT_GROUP' };
  }
  if (explicitGroup.rows.length === 1 && event.primaryCityId) {
    const { sourceId, metaExternalId } = explicitGroup.rows[0];
    // Exact key comparison keeps the sourceId/metaExternalId index usable.
    const matchingPages = await client.query(`
      SELECT DISTINCT page.id, page.slug
      FROM "EventSourceLink" sibling_link
      JOIN "Event" sibling_event ON sibling_event.id = sibling_link."eventId"
      JOIN "EventPageEvent" page_link ON page_link."eventId" = sibling_event.id
      JOIN "EventPage" page ON page.id = page_link."eventPageId"
      WHERE sibling_link."sourceId" = $1 AND sibling_link."metaExternalId" = $2
        AND sibling_event."primaryCityId" = $3
        AND sibling_event.id <> $4
      ORDER BY page.id
      LIMIT 2
    `, [sourceId, metaExternalId, event.primaryCityId, eventId]);
    if (matchingPages.rows.length > 1) {
      return { created: false, reviewRequired: true, reason: 'PROVIDER_GROUP_HAS_MULTIPLE_EVENTPAGES' };
    }
    if (matchingPages.rows.length === 1) {
      const pageId = matchingPages.rows[0].id;
      const adapter = { transaction: (callback) => callback({ query: (sql, params) => client.query(sql, params) }) };
      const page = await appendAdminEventPageEventsBatch(adapter, pageId, {
        eventIds: [eventId],
        changeNote: `Автопривязка синхронизацией: одинаковый Ticketscloud metaExternalId и город (${event.cityTitle})`,
      }, null, { allowPublished: true });
      return { created: false, grouped: true, id: page.id, slug: page.slug };
    }
  }

  const candidate = isHarryPotterCombo
    ? HARRY_POTTER_SPB_SLUG
    : eventPageCandidateSlug(event.slug, event.id);
  const pageTitle = String(event.overrideTitle || event.title || 'Событие').trim();
  const adapter = { transaction: (callback) => callback({ query: (sql, params) => client.query(sql, params) }) };
  const page = await createAdminEventPage(adapter, {
    slug: candidate,
    title: pageTitle,
    summary: null,
    content: { sections: [] },
    seoH1: pageTitle,
    seoTitle: `${pageTitle} | Дайбилет`,
    seoDescription: null,
    canonicalPath: null,
    eventIds: [eventId],
    changeNote: explicitGroup.rows.length
      ? 'Создан отдельный черновик: автоматическая привязка по Ticketscloud metaExternalId не была однозначной; требуется проверка'
      : 'Автоматически создан черновик EventPage при синхронизации события; требуется редакционная проверка',
  });
  return { created: true, id: page.id, slug: page.slug };
}

export async function publishAdminEventPage(db, id, actorId = null, { skipReadback = false } = {}) {
  return db.transaction(async ({ query }) => {
    const existing = await query(`SELECT * FROM "EventPage" WHERE id = $1 FOR UPDATE`, [id]);
    const page = existing.rows[0];
    if (!page) return null;
    if (page.status !== 'READY') throw new Error('EventPage must be READY before publishing');
    const content = page.content && typeof page.content === 'object' ? page.content : {};
    const sections = Array.isArray(content.sections) ? content.sections : [];
    const hasText = Boolean(String(page.summary || content.summary || '').trim()) || sections.some((section) =>
      String(section?.body || '').trim() || (Array.isArray(section?.items) && section.items.some((item) => String(item?.title || '').trim() || String(item?.description || '').trim())),
    );
    if (!hasText) throw new Error('EventPage needs editorial text before publishing');
    const published = await query(`UPDATE "EventPage" SET "publishedAt" = COALESCE("publishedAt", now()), "updatedAt" = now() WHERE id = $1 RETURNING *`, [id]);
    const sourceState = await currentSourceState(query, id);
    await appendPageRevision(query, id, published.rows[0], { changeNote: 'Опубликован текст EventPage', actorId, sourceState });
    return skipReadback ? published.rows[0] : readPage(query, id);
  });
}

/**
 * Keep editorial EventPages indexable only while a published page represents
 * something customers can still buy. Called after catalog syncs and by the
 * periodic reconciliation job because sessions can expire without a sync.
 */
export async function reconcileActiveRewriteIndexability(db, { actorId = null, dryRun = false } = {}) {
  return db.transaction(async ({ query }) => {
    const result = await query(`
      SELECT page.*,
        EXISTS (
          SELECT 1
          FROM "EventPageEvent" link
          JOIN "Event" event ON event.id = link."eventId"
          JOIN "EventOffer" offer ON offer."eventId" = event.id AND offer.active IS NOT FALSE
          WHERE link."eventPageId" = page.id
            AND upper(coalesce(event.status::text, '')) <> 'HIDDEN'
            AND (
              (upper(event.kind::text) = 'OPEN_DATE'
                AND (event."openDateValidTo" IS NULL OR event."openDateValidTo" >= now()))
              OR EXISTS (
                SELECT 1 FROM "EventSession" session
                WHERE session."eventId" = event.id
                  AND session."isActive" IS NOT FALSE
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
        ) AS "hasSaleableEvents",
        EXISTS (
          SELECT 1
          FROM "EventPageEvent" link
          JOIN "Event" event ON event.id = link."eventId"
          JOIN "EventOffer" offer ON offer."eventId" = event.id AND offer.active IS NOT FALSE
          JOIN "EventSession" session ON session."eventId" = event.id
          WHERE link."eventPageId" = page.id
            AND upper(coalesce(event.status::text, '')) <> 'HIDDEN'
            AND session."isActive" IS NOT FALSE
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
        ) AS "hasActiveSaleableSessions",
        EXISTS (
          SELECT 1 FROM "EventPageRoute" route
          WHERE route."eventPageId" = page.id AND lower(route.path) = lower('/events/' || page.slug)
        ) AS "hasSelfRoute"
      FROM "EventPage" page
      WHERE page.status = 'READY'
        AND page."publishedAt" IS NOT NULL
        AND page.content->'activeEditorialText'->>'status' = 'ACTIVE_EDITORIAL_REWRITE'
      ORDER BY page.id
      FOR UPDATE OF page
    `);

    const summary = {
      checked: result.rows.length,
      currentlyIndexed: 0,
      currentlyNoindex: 0,
      indexed: 0,
      noindex: 0,
      changed: [],
      changedToIndex: 0,
      changedToNoindex: 0,
      historyRecorded: 0,
      historyWouldRecord: 0,
      flagChangedToIndex: 0,
      flagChangedToNoindex: 0,
      canonicalOnlyChanges: 0,
      reviewRequired: [],
    };

    for (const page of result.rows) {
      if (page.isIndexable === true) summary.currentlyIndexed += 1;
      else summary.currentlyNoindex += 1;
      const canonicalPath = `/events/${page.slug}`;
      const canonicalCompatible = !page.canonicalPath || page.canonicalPath === canonicalPath;
      const canIndex = page.hasSaleableEvents === true && page.hasSelfRoute === true && canonicalCompatible;
      // The public route resolver already emits /events/{slug} as the self-canonical
      // when the stored value is empty. Persist it when promoting a page to index,
      // but do not rewrite existing indexable pages that already resolve correctly.
      const nextCanonical = page.canonicalPath || (!page.isIndexable && canIndex && page.hasSelfRoute ? canonicalPath : null);
      const nextIndexable = canIndex;
      const transitionReason = !page.hasSelfRoute
        ? 'MISSING_SELF_ROUTE'
        : !canonicalCompatible
          ? 'CANONICAL_MISMATCH'
          : page.hasSaleableEvents
            ? 'ACTIVE_SALEABLE_PRODUCT'
            : 'NO_ACTIVE_SALEABLE_PRODUCT';
      const indexabilityFlagChanges = page.isIndexable !== nextIndexable;
      if (indexabilityFlagChanges && nextIndexable) summary.flagChangedToIndex += 1;
      else if (indexabilityFlagChanges) summary.flagChangedToNoindex += 1;
      else if (page.canonicalPath !== nextCanonical) summary.canonicalOnlyChanges += 1;
      if (!page.hasSelfRoute || !canonicalCompatible) {
        summary.reviewRequired.push({
          id: page.id,
          slug: page.slug,
          reason: !page.hasSelfRoute ? 'missing-self-route' : 'canonical-mismatch',
          canonicalPath: page.canonicalPath,
          hasSaleableEvents: page.hasSaleableEvents,
        });
      }

      if (page.isIndexable === nextIndexable && page.canonicalPath === nextCanonical) {
        if (nextIndexable) summary.indexed += 1;
        else summary.noindex += 1;
        continue;
      }

      if (dryRun) {
        summary.changed.push({
          id: page.id,
          slug: page.slug,
          isIndexable: nextIndexable,
          canonicalPath: nextCanonical,
          reason: transitionReason,
          hasActiveSaleableSessions: page.hasActiveSaleableSessions === true,
          hasActiveSaleableProduct: page.hasSaleableEvents === true,
          algorithmVersion: EVENT_PAGE_SEO_ALGORITHM_VERSION,
          dryRun: true,
        });
        if (nextIndexable) {
          summary.indexed += 1;
          summary.changedToIndex += 1;
        } else {
          summary.noindex += 1;
          summary.changedToNoindex += 1;
        }
        if (indexabilityFlagChanges) summary.historyWouldRecord += 1;
        continue;
      }

      const updated = await query(`
        UPDATE "EventPage"
        SET "isIndexable" = $2, "canonicalPath" = $3, "updatedAt" = now()
        WHERE id = $1
        RETURNING *
      `, [page.id, nextIndexable, nextCanonical]);
      if (indexabilityFlagChanges) {
        await query(`
          INSERT INTO "EventPageSeoStatusHistory" (
            id, "eventPageId", "previousSeoStatus", "newSeoStatus", reason,
            "hasActiveSaleableSessions", "hasActiveSaleableProduct", "recalculatedAt", "algorithmVersion"
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        `, [
          randomUUID(),
          page.id,
          page.isIndexable === true ? 'INDEXABLE' : 'NOINDEX',
          nextIndexable ? 'INDEXABLE' : 'NOINDEX',
          transitionReason,
          page.hasActiveSaleableSessions === true,
          page.hasSaleableEvents === true,
          new Date(),
          EVENT_PAGE_SEO_ALGORITHM_VERSION,
        ]);
        summary.historyRecorded += 1;
      }
      await appendPageRevision(query, page.id, updated.rows[0], {
        changeNote: nextIndexable
          ? 'Автопересчёт индексации: есть активные продаваемые показы редакционного рерайта'
          : 'Автопересчёт индексации: активных продаваемых показов нет или требуется проверка маршрута/canonical',
        actorId,
      });
      summary.changed.push({
        id: page.id,
        slug: page.slug,
        isIndexable: nextIndexable,
        canonicalPath: nextCanonical,
        reason: transitionReason,
        hasActiveSaleableSessions: page.hasActiveSaleableSessions === true,
        hasActiveSaleableProduct: page.hasSaleableEvents === true,
        algorithmVersion: EVENT_PAGE_SEO_ALGORITHM_VERSION,
      });
      if (nextIndexable) {
        summary.indexed += 1;
        summary.changedToIndex += 1;
      } else {
        summary.noindex += 1;
        summary.changedToNoindex += 1;
      }
    }

    return summary;
  });
}

export async function createAdminEventPage(db, payload, actorId = null) {
  const page = normalizePage(payload, { creating: true });
  return db.transaction(async ({ query }) => {
    const sourceResult = await query(`
      SELECT event.id, event.title, event.slug, event.description, event_override."shortDescription",
        event."imageUrl", event."seoH1", event."seoTitle", event."seoDescription",
        event."canonicalPath", event."isIndexable", event.kind, event."purchaseFlow",
        event."managementMode", event."primaryCityId", city.title AS "cityTitle", event."venueId",
        venue.title AS "venueTitle", venue.address AS "venueAddress", supplier.title AS "supplierTitle",
        COALESCE(source_data.sources, '[]'::jsonb) AS sources
      FROM "Event" event
      LEFT JOIN "EventOverride" event_override ON event_override."eventId" = event.id
      LEFT JOIN "City" city ON city.id = event."primaryCityId"
      LEFT JOIN "Venue" venue ON venue.id = event."venueId"
      LEFT JOIN "Supplier" supplier ON supplier.id = COALESCE(event."supplierId", (
        SELECT supplier_event."supplierId" FROM "SupplierEvent" supplier_event
        WHERE supplier_event."eventId" = event.id AND supplier_event."isActive" IS TRUE
        ORDER BY supplier_event."isPrimary" DESC, supplier_event."createdAt" ASC LIMIT 1
      ))
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
          'code', source.code, 'name', source.name,
          'externalId', source_link."externalId", 'metaExternalId', source_link."metaExternalId",
          'sourceUrl', source_link."sourceUrl"
        ) ORDER BY source.code, source_link."externalId") AS sources
        FROM "EventSourceLink" source_link JOIN "Source" source ON source.id = source_link."sourceId"
        WHERE source_link."eventId" = event.id
      ) source_data ON true
      WHERE event.id = ANY($1::text[])
    `, [page.eventIds]);
    if (sourceResult.rows.length !== page.eventIds.length) throw new Error('One or more Event ids do not exist');

    // EventPage is the stable editorial page candidate. City-qualified slugs
    // distinguish independent local events and tour stops without changing
    // public Event routes or inferring that records belong to one page.
    const primaryCitySlug = page.eventIds.length === 1 ? citySlug(sourceResult.rows[0]?.cityTitle) : '';
    const cityQualifiedSlug = primaryCitySlug && !page.slug.endsWith(`-${primaryCitySlug}`)
      ? `${page.slug}-${primaryCitySlug}`
      : page.slug;
    const slugFamily = cityQualifiedSlug.replace(/-\d+$/u, '') || cityQualifiedSlug;
    await query('SELECT pg_advisory_xact_lock(hashtext($1))', [`event-page-slug:${slugFamily}`]);
    let allocatedSlug = cityQualifiedSlug;
    let suffix = 2;
    while (true) {
      const existingSlug = await query(`
        SELECT 1 FROM "EventPage" WHERE slug = $1
        UNION ALL
        SELECT 1 FROM "EventPageRoute" WHERE path = $2
        LIMIT 1
      `, [allocatedSlug, `/events/${allocatedSlug}`]);
      if (!existingSlug.rows.length) break;
      allocatedSlug = `${cityQualifiedSlug}-${suffix}`;
      suffix += 1;
    }

    const insert = await query(`
      INSERT INTO "EventPage" (id, slug, title, summary, "heroImageUrl", content, "seoH1", "seoTitle", "seoDescription", "canonicalPath", status, "isIndexable", "updatedAt")
      VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, 'DRAFT', false, now())
      RETURNING id
    `, [randomUUID(), allocatedSlug, page.title, page.summary, page.heroImageUrl, JSON.stringify(page.content), page.seoH1, page.seoTitle, page.seoDescription, page.canonicalPath]);
    const id = insert.rows[0].id;
    const allocatedPage = { ...page, slug: allocatedSlug };

    const candidatePath = `/events/${allocatedSlug}`;
    const candidateRoute = await query(`
      INSERT INTO "EventPageRoute" (id, "eventPageId", path, kind, source)
      VALUES ($1, $2, $3, 'CANDIDATE', 'event-page-draft')
      ON CONFLICT (path) DO NOTHING
      RETURNING id, "eventPageId", path, kind, source, "createdAt"
    `, [randomUUID(), id, candidatePath]);

    for (const [position, eventId] of page.eventIds.entries()) {
      const source = sourceResult.rows.find((row) => row.id === eventId);
      await query(`
        INSERT INTO "EventPageEvent" (id, "eventPageId", "eventId", position, role, "sourceSnapshot")
        VALUES ($1, $2, $3, $4, $5, $6::jsonb)
      `, [randomUUID(), id, eventId, position, position === 0 ? 'PRIMARY' : 'PURCHASE_OPTION', JSON.stringify(source)]);
    }
    await appendPageRevision(query, id, allocatedPage, {
      changeNote: page.changeNote,
      actorId,
      sourceState: {
        events: sourceResult.rows.map((source, position) => ({
          eventId: page.eventIds[position],
          position,
          role: position === 0 ? 'PRIMARY' : 'PURCHASE_OPTION',
          sourceSnapshot: source,
        })),
        routes: candidateRoute.rows,
      },
    });
    return readPage(query, id);
  });
}

export async function updateAdminEventPage(db, id, payload, actorId = null, { skipReadback = false } = {}) {
  const page = normalizePage(payload);
  return db.transaction(async ({ query }) => {
    const existing = await query(`SELECT id, status FROM "EventPage" WHERE id = $1 FOR UPDATE`, [id]);
    if (!existing.rows.length) return null;
    if (page.isIndexable === true && page.status !== 'READY' && existing.rows[0].status !== 'READY') {
      throw new Error('Only READY EventPages can be indexable');
    }
    const updated = await query(`
      UPDATE "EventPage" SET slug = $2, title = $3, summary = $4,
        "heroImageUrl" = CASE WHEN $5::boolean THEN $6 ELSE "heroImageUrl" END,
        content = CASE WHEN $14::boolean THEN $7::jsonb ELSE content END,
        "seoH1" = $8, "seoTitle" = $9, "seoDescription" = $10, "canonicalPath" = $11,
        status = COALESCE($12, status),
        "publishedAt" = CASE WHEN COALESCE($12, status) = 'READY' THEN "publishedAt" ELSE NULL END,
        "isIndexable" = COALESCE($13, "isIndexable"),
        "updatedAt" = now()
      WHERE id = $1 RETURNING *
    `, [id, page.slug, page.title, page.summary, page.hasHeroImageUrl, page.heroImageUrl ?? null, page.hasContent ? JSON.stringify(page.content) : null, page.seoH1, page.seoTitle, page.seoDescription, page.canonicalPath, page.status ?? null, page.isIndexable ?? null, page.hasContent]);
    const sourceState = await currentSourceState(query, id);
    await appendPageRevision(query, id, updated.rows[0], { changeNote: page.changeNote, actorId, sourceState });
    return skipReadback ? updated.rows[0] : readPage(query, id);
  });
}

export async function replaceAdminEventPageEvents(db, id, payload, actorId = null) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid EventPage events payload');
  const eventIds = normalizeEventIds(payload.eventIds);
  const changeNote = optionalText(payload.changeNote, 'changeNote', 1000);
  return db.transaction(async ({ query }) => {
    const page = await query(`SELECT * FROM "EventPage" WHERE id = $1 FOR UPDATE`, [id]);
    if (!page.rows[0]) return null;
    const sourceResult = await query(`
      SELECT event.id, event.title, event.slug, event.description, event_override."shortDescription",
        event."imageUrl", event."seoH1", event."seoTitle", event."seoDescription",
        event."canonicalPath", event."isIndexable", event.kind, event."purchaseFlow",
        event."managementMode", event."primaryCityId", city.title AS "cityTitle", event."venueId",
        venue.title AS "venueTitle", venue.address AS "venueAddress", supplier.title AS "supplierTitle",
        COALESCE(source_data.sources, '[]'::jsonb) AS sources
      FROM "Event" event
      LEFT JOIN "EventOverride" event_override ON event_override."eventId" = event.id
      LEFT JOIN "City" city ON city.id = event."primaryCityId"
      LEFT JOIN "Venue" venue ON venue.id = event."venueId"
      LEFT JOIN "Supplier" supplier ON supplier.id = COALESCE(event."supplierId", (
        SELECT supplier_event."supplierId" FROM "SupplierEvent" supplier_event
        WHERE supplier_event."eventId" = event.id AND supplier_event."isActive" IS TRUE
        ORDER BY supplier_event."isPrimary" DESC, supplier_event."createdAt" ASC LIMIT 1
      ))
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
          'code', source.code, 'name', source.name,
          'externalId', source_link."externalId", 'metaExternalId', source_link."metaExternalId",
          'sourceUrl', source_link."sourceUrl"
        ) ORDER BY source.code, source_link."externalId") AS sources
        FROM "EventSourceLink" source_link JOIN "Source" source ON source.id = source_link."sourceId"
        WHERE source_link."eventId" = event.id
      ) source_data ON true
      WHERE event.id = ANY($1::text[])
    `, [eventIds]);
    if (sourceResult.rows.length !== eventIds.length) throw new Error('One or more Event ids do not exist');

    const reassignedDraftShells = [];
    for (const eventId of eventIds) {
      const existingLink = await query(`
        SELECT page.id, page.slug FROM "EventPageEvent" event_link
        JOIN "EventPage" page ON page.id = event_link."eventPageId"
        WHERE event_link."eventId" = $1 FOR UPDATE OF page, event_link
      `, [eventId]);
      const existingPage = existingLink.rows[0];
      if (!existingPage || existingPage.id === id) continue;

      const safeShell = await query(`
        SELECT page.id, page.slug FROM "EventPage" page
        WHERE page.id = $1 AND page.status = 'DRAFT' AND page."publishedAt" IS NULL
          AND page."isIndexable" IS FALSE AND page.summary IS NULL
          AND page.content = '{"sections":[]}'::jsonb
          AND (SELECT count(*) FROM "EventPageEvent" owned WHERE owned."eventPageId" = page.id) = 1
          AND (SELECT count(*) FROM "EventPageRevision" revision WHERE revision."eventPageId" = page.id) = 1
          AND (SELECT count(*) FROM "EventPageRoute" route WHERE route."eventPageId" = page.id) = 1
          AND EXISTS (
            SELECT 1 FROM "EventPageRoute" route
            WHERE route."eventPageId" = page.id AND route.kind = 'CANDIDATE'
              AND route.source = 'event-page-draft' AND route.path = '/events/' || page.slug
          )
        FOR UPDATE
      `, [existingPage.id]);
      if (!safeShell.rows[0]) {
        throw new Error(`Event ${eventId} already belongs to another EventPage; only an empty unpublished sync shell can be reassigned`);
      }

      const shell = safeShell.rows[0];
      const candidatePath = `/events/${shell.slug}`;
      const pathOwner = await query(`SELECT 1 FROM "EventPageRoute" WHERE "eventPageId" = $1 AND path = $2 LIMIT 1`, [id, candidatePath]);
      if (!pathOwner.rows.length) {
        await query(`UPDATE "EventPageRoute" SET "eventPageId" = $2, source = 'reused-draft-shell' WHERE "eventPageId" = $1`, [shell.id, id]);
      }
      await query(`DELETE FROM "EventPage" WHERE id = $1`, [shell.id]);
      reassignedDraftShells.push({ eventId, removedDraftPageId: shell.id, removedDraftSlug: shell.slug });
    }

    await query(`DELETE FROM "EventPageEvent" WHERE "eventPageId" = $1`, [id]);
    for (const [position, eventId] of eventIds.entries()) {
      const source = sourceResult.rows.find((row) => row.id === eventId);
      await query(`
        INSERT INTO "EventPageEvent" (id, "eventPageId", "eventId", position, role, "sourceSnapshot")
        VALUES ($1, $2, $3, $4, $5, $6::jsonb)
      `, [randomUUID(), id, eventId, position, position === 0 ? 'PRIMARY' : 'PURCHASE_OPTION', JSON.stringify(source)]);
    }
    await query(`UPDATE "EventPage" SET "updatedAt" = now() WHERE id = $1`, [id]);
    const sourceState = await currentSourceState(query, id);
    sourceState.events = sourceState.events.map((eventLink, position) => ({
      ...eventLink,
      sourceSnapshot: sourceResult.rows.find((row) => row.id === eventLink.eventId) ?? eventLink.sourceSnapshot,
      position,
      role: position === 0 ? 'PRIMARY' : 'PURCHASE_OPTION',
    }));
    if (reassignedDraftShells.length) sourceState.reassignedDraftShells = reassignedDraftShells;
    if (payload.membershipMove && typeof payload.membershipMove === 'object') {
      sourceState.membershipMove = {
        eventId: String(payload.membershipMove.eventId || ''),
        fromPageId: String(payload.membershipMove.fromPageId || ''),
        fromPageSlug: String(payload.membershipMove.fromPageSlug || ''),
      };
    }
    await appendPageRevision(query, id, page.rows[0], {
      changeNote: changeNote || (reassignedDraftShells.length ? 'К EventPage привязано событие из пустого синхронизационного черновика' : null),
      actorId,
      sourceState,
    });
    return readPage(query, id);
  });
}

/**
 * Append an Event ID batch without replacing existing links.
 * The request is atomic; up to 5,000 IDs are accepted and inserted in SQL chunks of 500.
 * Repeating a successful request is safe: IDs already linked to this page are reported,
 * while IDs owned by another page reject the whole transaction. Published pages stay
 * protected by default; trusted sync code may opt in for an explicit provider match.
 */
export async function appendAdminEventPageEventsBatch(db, id, payload, actorId = null, { allowPublished = false } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid EventPage batch payload');
  const eventIds = normalizeEventPageBatchAppendIds(payload.eventIds);
  const changeNote = optionalText(payload.changeNote, 'changeNote', 1000);

  return db.transaction(async ({ query }) => {
    const pageResult = await query(`SELECT * FROM "EventPage" WHERE id = $1 FOR UPDATE`, [id]);
    const page = pageResult.rows[0];
    if (!page) return null;
    if (!allowPublished && (page.publishedAt != null || page.isIndexable === true)) {
      throw new Error('Batch EventPage links can only be changed before publication');
    }

    const sourceResult = await query(`
      SELECT event.id, event.title, event.slug, event.description, event_override."shortDescription",
        event."imageUrl", event."seoH1", event."seoTitle", event."seoDescription",
        event."canonicalPath", event."isIndexable", event.kind, event."purchaseFlow",
        event."managementMode", event."primaryCityId", city.title AS "cityTitle", event."venueId",
        venue.title AS "venueTitle", venue.address AS "venueAddress", supplier.title AS "supplierTitle",
        COALESCE(source_data.sources, '[]'::jsonb) AS sources
      FROM "Event" event
      LEFT JOIN "EventOverride" event_override ON event_override."eventId" = event.id
      LEFT JOIN "City" city ON city.id = event."primaryCityId"
      LEFT JOIN "Venue" venue ON venue.id = event."venueId"
      LEFT JOIN "Supplier" supplier ON supplier.id = COALESCE(event."supplierId", (
        SELECT supplier_event."supplierId" FROM "SupplierEvent" supplier_event
        WHERE supplier_event."eventId" = event.id AND supplier_event."isActive" IS TRUE
        ORDER BY supplier_event."isPrimary" DESC, supplier_event."createdAt" ASC LIMIT 1
      ))
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
          'code', source.code, 'name', source.name,
          'externalId', source_link."externalId", 'metaExternalId', source_link."metaExternalId",
          'sourceUrl', source_link."sourceUrl"
        ) ORDER BY source.code, source_link."externalId") AS sources
        FROM "EventSourceLink" source_link JOIN "Source" source ON source.id = source_link."sourceId"
        WHERE source_link."eventId" = event.id
      ) source_data ON true
      WHERE event.id = ANY($1::text[])
    `, [eventIds]);
    if (sourceResult.rows.length !== eventIds.length) throw new Error('One or more Event ids do not exist');

    const existingLinks = await query(`
      SELECT "eventId", "eventPageId"
      FROM "EventPageEvent"
      WHERE "eventId" = ANY($1::text[])
      FOR UPDATE
    `, [eventIds]);
    const existingByEvent = new Map(existingLinks.rows.map((row) => [row.eventId, row.eventPageId]));
    const conflicts = existingLinks.rows.filter((row) => row.eventPageId !== id).map((row) => row.eventId);
    if (conflicts.length) {
      throw new Error(`Event ids already belong to another EventPage: ${conflicts.slice(0, 20).join(', ')}${conflicts.length > 20 ? '…' : ''}`);
    }

    const alreadyLinkedEventIds = eventIds.filter((eventId) => existingByEvent.get(eventId) === id);
    const newEventIds = eventIds.filter((eventId) => !existingByEvent.has(eventId));
    if (!newEventIds.length) {
      const countResult = await query(`SELECT count(*)::int AS "eventCount" FROM "EventPageEvent" WHERE "eventPageId" = $1`, [id]);
      return {
        id: page.id,
        slug: page.slug,
        status: page.status,
        addedCount: 0,
        alreadyLinkedCount: alreadyLinkedEventIds.length,
        eventCount: countResult.rows[0]?.eventCount ?? 0,
        addedEventIds: [],
        alreadyLinkedEventIds,
      };
    }

    const sourceByEvent = new Map(sourceResult.rows.map((row) => [row.id, row]));
    const existingCountResult = await query(`
      SELECT count(*)::int AS "eventCount", COALESCE(max(position), -1)::int AS "maxPosition"
      FROM "EventPageEvent" WHERE "eventPageId" = $1
    `, [id]);
    const previousEventCount = Number(existingCountResult.rows[0]?.eventCount ?? 0);
    const firstPosition = Number(existingCountResult.rows[0]?.maxPosition ?? -1) + 1;

    for (let offset = 0; offset < newEventIds.length; offset += EVENT_PAGE_BATCH_INSERT_SIZE) {
      const chunk = newEventIds.slice(offset, offset + EVENT_PAGE_BATCH_INSERT_SIZE);
      const values = [];
      const params = [];
      for (const [chunkPosition, eventId] of chunk.entries()) {
        const position = firstPosition + offset + chunkPosition;
        const source = sourceByEvent.get(eventId);
        const base = params.length;
        params.push(randomUUID(), id, eventId, position, position === 0 ? 'PRIMARY' : 'PURCHASE_OPTION', JSON.stringify(source));
        values.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}::jsonb)`);
      }
      await query(`
        INSERT INTO "EventPageEvent" (id, "eventPageId", "eventId", position, role, "sourceSnapshot")
        VALUES ${values.join(', ')}
      `, params);
    }

    await query(`UPDATE "EventPage" SET "updatedAt" = now() WHERE id = $1`, [id]);
    const membershipResult = await query(`
      SELECT "eventId", position, role FROM "EventPageEvent"
      WHERE "eventPageId" = $1 ORDER BY position, "createdAt"
    `, [id]);
    const routesResult = await query(`
      SELECT path, kind, source, "createdAt" FROM "EventPageRoute"
      WHERE "eventPageId" = $1 ORDER BY "createdAt"
    `, [id]);
    const tourGroupResult = await query(`SELECT "tourGroupId" FROM "EventPage" WHERE id = $1`, [id]);
    const sourceState = {
      events: membershipResult.rows,
      routes: routesResult.rows,
      tourGroupId: tourGroupResult.rows[0]?.tourGroupId ?? null,
      batchAppend: {
        addedEventIds: newEventIds,
        alreadyLinkedEventIds,
        previousEventCount,
        eventCount: previousEventCount + newEventIds.length,
      },
    };
    await appendPageRevision(query, id, page, {
      changeNote: changeNote || `Пакетно добавлено Event ID: ${newEventIds.length}`,
      actorId,
      sourceState,
    });

    return {
      id: page.id,
      slug: page.slug,
      status: page.status,
      addedCount: newEventIds.length,
      alreadyLinkedCount: alreadyLinkedEventIds.length,
      eventCount: previousEventCount + newEventIds.length,
      addedEventIds: newEventIds,
      alreadyLinkedEventIds,
    };
  });
}

/**
 * Reconcile saleable imported Events against existing explicitly reviewed
 * merge groups before creating draft shells. This is intentionally narrower
 * than fuzzy deduplication: provider, city, venue, normalized title and a
 * unique existing page/group must all agree.
 */
export async function reconcileImportedEventsWithReviewedGroups(client, eventIds) {
  const ids = [...new Set((eventIds || []).map((value) => String(value || '').trim()).filter(Boolean))];
  const result = { attachedCount: 0, reviewRequiredEventIds: [], groups: [] };
  if (!ids.length) return result;

  const candidatesResult = await client.query(`
    SELECT event.id, event."primaryCityId" AS "cityId", event."venueId" AS "venueId",
      COALESCE(NULLIF(event_override.title, ''), event.title) AS title,
      event_override."mergeGroupKey" AS "mergeGroupKey",
      array_agg(DISTINCT source_link."sourceId") FILTER (WHERE source_link."sourceId" IS NOT NULL) AS "sourceIds"
    FROM "Event" event
    LEFT JOIN "EventOverride" event_override ON event_override."eventId" = event.id
    JOIN "EventSourceLink" source_link ON source_link."eventId" = event.id
    JOIN "Source" source ON source.id = source_link."sourceId"
    WHERE event.id = ANY($1::text[])
      AND upper(event.status::text) <> 'HIDDEN'
      AND NOT EXISTS (SELECT 1 FROM "EventPageEvent" direct_link WHERE direct_link."eventId" = event.id)
      AND EXISTS (
        SELECT 1 FROM "EventOffer" offer
        WHERE offer."eventId" = event.id AND offer.active IS NOT FALSE
      )
      AND (
        (upper(event.kind::text) = 'OPEN_DATE' AND (event."openDateValidTo" IS NULL OR event."openDateValidTo" >= now()) AND EXISTS (
          SELECT 1 FROM "EventOffer" offer WHERE offer."eventId" = event.id AND offer.active IS NOT FALSE
        ))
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
    GROUP BY event.id, event."primaryCityId", event."venueId", event.title, event_override.title, event_override."mergeGroupKey"
  `, [ids]);
  const candidates = candidatesResult.rows;
  if (!candidates.length) return result;

  const anchorsResult = await client.query(`
    WITH candidates AS (
      SELECT DISTINCT event."primaryCityId" AS "cityId", event."venueId" AS "venueId", source_link."sourceId"
      FROM "Event" event
      JOIN "EventSourceLink" source_link ON source_link."eventId" = event.id
      WHERE event.id = ANY($1::text[])
    )
    SELECT DISTINCT anchor_link."eventId" AS "anchorEventId", anchor."primaryCityId" AS "cityId",
      anchor."venueId" AS "venueId", anchor_source."sourceId",
      COALESCE(NULLIF(anchor_override.title, ''), anchor.title) AS title,
      anchor_override."mergeGroupKey" AS "mergeGroupKey",
      page.id AS "eventPageId", page.slug
    FROM candidates candidate
    JOIN "Event" anchor ON anchor."primaryCityId" = candidate."cityId" AND anchor."venueId" = candidate."venueId"
    JOIN "EventOverride" anchor_override ON anchor_override."eventId" = anchor.id
      AND NULLIF(trim(anchor_override."mergeGroupKey"), '') IS NOT NULL
    JOIN "EventSourceLink" anchor_source ON anchor_source."eventId" = anchor.id AND anchor_source."sourceId" = candidate."sourceId"
    JOIN "EventPageEvent" anchor_link ON anchor_link."eventId" = anchor.id
    JOIN "EventPage" page ON page.id = anchor_link."eventPageId"
    WHERE candidate."cityId" IS NOT NULL AND candidate."venueId" IS NOT NULL
  `, [ids]);
  const anchors = anchorsResult.rows;
  const decisions = classifyReviewedMergeCandidates(candidates, anchors);
  result.reviewRequiredEventIds = decisions.filter((decision) => decision.status === 'REVIEW_REQUIRED').map((decision) => decision.eventId);

  const byPage = new Map();
  for (const decision of decisions) {
    if (decision.status !== 'ATTACH_REVIEWED_GROUP') continue;
    const group = byPage.get(decision.eventPageId) || { slug: decision.slug, mergeGroupKey: decision.mergeGroupKey, eventIds: [] };
    group.eventIds.push(decision.eventId);
    byPage.set(decision.eventPageId, group);
  }

  for (const [eventPageId, group] of byPage) {
    const uniqueEventIds = [...new Set(group.eventIds)];
    const overrideResult = await client.query(`
      WITH incoming AS (
        SELECT * FROM unnest($1::text[], $2::text[], $3::text[]) AS rows("eventId", "mergeGroupKey", id)
      )
      INSERT INTO "EventOverride" (id, "eventId", "mergeGroupKey", "updatedAt")
      SELECT incoming.id, incoming."eventId", incoming."mergeGroupKey", now()
      FROM incoming
      ON CONFLICT ("eventId") DO UPDATE SET
        "mergeGroupKey" = EXCLUDED."mergeGroupKey", "updatedAt" = now()
      WHERE "EventOverride"."mergeGroupKey" IS NULL
        OR "EventOverride"."mergeGroupKey" = EXCLUDED."mergeGroupKey"
      RETURNING "eventId"
    `, [uniqueEventIds, uniqueEventIds.map(() => group.mergeGroupKey), uniqueEventIds.map(() => randomUUID())]);
    if (overrideResult.rows.length !== uniqueEventIds.length) {
      throw new Error(`Reviewed merge-group ownership conflict while reconciling EventPage ${eventPageId}`);
    }

    const adapter = { transaction: (callback) => callback({ query: (sql, params) => client.query(sql, params) }) };
    const page = await appendAdminEventPageEventsBatch(adapter, eventPageId, {
      eventIds: uniqueEventIds,
      changeNote: `Автопривязка после синка по подтверждённой mergeGroupKey ${group.mergeGroupKey}: совпали поставщик, город, площадка и нормализованное название`,
    }, null, { allowPublished: true });
    if (!page) throw new Error(`Reviewed merge-group EventPage not found: ${eventPageId}`);
    result.attachedCount += page.addedCount;
    result.groups.push({ eventPageId, slug: group.slug, mergeGroupKey: group.mergeGroupKey, addedCount: page.addedCount });
  }

  return result;
}

async function detachEventFromPage(query, page, eventId, destinationPageId, actorId = null) {
  const links = await query(`
    SELECT "eventId", position, role, "sourceSnapshot"
    FROM "EventPageEvent" WHERE "eventPageId" = $1
    ORDER BY position, "createdAt" FOR UPDATE
  `, [page.id]);
  if (!links.rows.some((row) => row.eventId === eventId)) throw new Error('Event is not linked to the source EventPage');
  if (links.rows.length === 1) {
    const safeShell = await query(`
      SELECT page.id FROM "EventPage" page
      WHERE page.id = $1 AND page.status = 'DRAFT' AND page."publishedAt" IS NULL
        AND page."isIndexable" IS FALSE AND page.summary IS NULL
        AND page.content = '{"sections":[]}'::jsonb
        AND (SELECT count(*) FROM "EventPageRevision" revision WHERE revision."eventPageId" = page.id) <= 2
        AND (SELECT count(*) FROM "EventPageRoute" route WHERE route."eventPageId" = page.id) = 1
        AND EXISTS (SELECT 1 FROM "EventPageRoute" route WHERE route."eventPageId" = page.id
          AND route.kind = 'CANDIDATE' AND route.source IN ('event-page-draft', 'reused-draft-shell')
          AND route.path = '/events/' || page.slug)
      FOR UPDATE
    `, [page.id]);
    if (!safeShell.rows.length) {
      throw new Error('Cannot move the only Event off an editorial EventPage; split from a multi-Event page or review its content first');
    }
  }

  await query(`DELETE FROM "EventPageEvent" WHERE "eventPageId" = $1 AND "eventId" = $2`, [page.id, eventId]);
  const remaining = links.rows.filter((row) => row.eventId !== eventId);
  if (remaining.length) {
    await query(`UPDATE "EventPageEvent" SET position = -position - 1 WHERE "eventPageId" = $1`, [page.id]);
    for (const [position, row] of remaining.entries()) {
      await query(`UPDATE "EventPageEvent" SET position = $3, role = $4 WHERE "eventPageId" = $1 AND "eventId" = $2`, [
        page.id,
        row.eventId,
        position,
        position === 0 ? 'PRIMARY' : 'PURCHASE_OPTION',
      ]);
    }
  }
  await query(`UPDATE "EventPage" SET "updatedAt" = now() WHERE id = $1`, [page.id]);
  const sourceState = await currentSourceState(query, page.id);
  sourceState.membershipMove = { eventId, toPageId: destinationPageId };
  await appendPageRevision(query, page.id, page, {
    changeNote: `Event ${eventId} перенесён в EventPage ${destinationPageId}`,
    actorId,
    sourceState,
  });
}

/** Move one Event/slot between editorial pages. The source page remains restorable. */
export async function moveAdminEventPageEvent(db, targetPageId, eventId, actorId = null) {
  const normalizedEventId = requiredText(eventId, 'eventId', 120);
  return db.transaction(async ({ query }) => {
    const targetResult = await query(`SELECT * FROM "EventPage" WHERE id = $1 FOR UPDATE`, [targetPageId]);
    if (!targetResult.rows[0]) return null;
    const currentLink = await query(`
      SELECT page.*, event_link."eventId"
      FROM "EventPageEvent" event_link JOIN "EventPage" page ON page.id = event_link."eventPageId"
      WHERE event_link."eventId" = $1 FOR UPDATE OF page, event_link
    `, [normalizedEventId]);
    const source = currentLink.rows[0];
    if (source?.id === targetPageId) return { target: await readPage(query, targetPageId), source: null, unchanged: true };
    if (source) {
      await detachEventFromPage(query, source, normalizedEventId, targetPageId, actorId);
    }
    const targetLinks = await query(`SELECT "eventId" FROM "EventPageEvent" WHERE "eventPageId" = $1 ORDER BY position, "createdAt"`, [targetPageId]);
    const adapter = { transaction: (callback) => callback({ query }) };
    const target = await replaceAdminEventPageEvents(adapter, targetPageId, {
      eventIds: [...targetLinks.rows.map((row) => row.eventId), normalizedEventId],
      changeNote: source ? `Event ${normalizedEventId} перенесён из ${source.slug}` : `Event ${normalizedEventId} связан с EventPage вручную`,
      membershipMove: source ? { eventId: normalizedEventId, fromPageId: source.id, fromPageSlug: source.slug } : null,
    }, actorId);
    return {
      target,
      source: source ? (await readPage(query, source.id)) : null,
      unchanged: false,
    };
  });
}

/** Split one Event/slot into a new private EventPage draft, retaining an audit revision on both pages. */
export async function splitAdminEventPageEvent(db, pageId, eventId, actorId = null) {
  const normalizedEventId = requiredText(eventId, 'eventId', 120);
  return db.transaction(async ({ query }) => {
    const pageResult = await query(`SELECT * FROM "EventPage" WHERE id = $1 FOR UPDATE`, [pageId]);
    const page = pageResult.rows[0];
    if (!page) return null;
    const links = await query(`SELECT "eventId" FROM "EventPageEvent" WHERE "eventPageId" = $1 ORDER BY position, "createdAt" FOR UPDATE`, [pageId]);
    if (links.rows.length < 2) throw new Error('A single-Event EventPage cannot be split; there is no other Event to keep on the original page');
    const adapter = { transaction: (callback) => callback({ query }) };
    await detachEventFromPage(query, page, normalizedEventId, 'new-event-page', actorId);
    const source = await query(`
      SELECT event.id, event.title, event.slug FROM "Event" event WHERE event.id = $1
    `, [normalizedEventId]);
    if (!source.rows[0]) throw new Error('Event not found');
    const created = await createAdminEventPage(adapter, {
      slug: eventPageCandidateSlug(source.rows[0].slug, source.rows[0].id),
      title: String(source.rows[0].title || 'Событие').trim(),
      summary: null,
      content: { sections: [] },
      seoH1: String(source.rows[0].title || 'Событие').trim(),
      seoTitle: `${String(source.rows[0].title || 'Событие').trim()} | Дайбилет`,
      seoDescription: null,
      canonicalPath: null,
      eventIds: [normalizedEventId],
      changeNote: `Event ${normalizedEventId} отделён из EventPage ${page.slug}; создан private draft без публикации и смены URL`,
    }, actorId);
    const separatedPageResult = await query(`SELECT * FROM "EventPage" WHERE id = $1 FOR UPDATE`, [created.id]);
    const separatedState = await currentSourceState(query, created.id);
    separatedState.membershipMove = {
      eventId: normalizedEventId,
      fromPageId: page.id,
      fromPageSlug: page.slug,
    };
    await appendPageRevision(query, created.id, separatedPageResult.rows[0], {
      changeNote: `Event ${normalizedEventId} отделён из ${page.slug}; перенос можно отменить из новой EventPage`,
      actorId,
      sourceState: separatedState,
    });
    const updatedSource = await readPage(query, pageId);
    const finalSeparated = await readPage(query, created.id);
    return { source: updatedSource, separated: finalSeparated };
  });
}

export async function addAdminEventPageRoute(db, id, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid EventPage route payload');
  const path = requiredText(payload.path, 'path', 1000);
  const kind = payload.kind ?? 'CANDIDATE';
  const source = optionalText(payload.source, 'source', 100);
  if (!/^\/events\/[a-z0-9а-яё-]+$/i.test(path)) throw new Error('path must be a clean /events/<slug> path');
  if (!ROUTE_KINDS.has(kind)) throw new Error('Invalid EventPage route kind');
  if (kind === 'CANDIDATE' && !source) throw new Error('source is required for candidate routes');
  return db.transaction(async ({ query }) => {
    const owner = await query(`SELECT * FROM "EventPage" WHERE id = $1 FOR UPDATE`, [id]);
    if (!owner.rows.length) return null;
    const result = await query(`
      INSERT INTO "EventPageRoute" (id, "eventPageId", path, kind, source)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id, "eventPageId", path, kind, source, "createdAt"
    `, [randomUUID(), id, path, kind, source]);
    await query(`UPDATE "EventPage" SET "updatedAt" = now() WHERE id = $1`, [id]);
    const sourceState = await currentSourceState(query, id);
    sourceState.routeChange = { operation: 'added', route: result.rows[0] };
    await appendPageRevision(query, id, owner.rows[0], { changeNote: `Added URL mapping candidate: ${path}`, sourceState });
    return result.rows[0];
  });
}

export async function deleteAdminEventPageRoute(db, id, routeId, actorId = null) {
  return db.transaction(async ({ query }) => {
    const owner = await query(`SELECT * FROM "EventPage" WHERE id = $1 FOR UPDATE`, [id]);
    if (!owner.rows.length) return false;
    const route = await query(`
      DELETE FROM "EventPageRoute" WHERE id = $1 AND "eventPageId" = $2 RETURNING id, path, kind, source, "createdAt"
    `, [routeId, id]);
    if (!route.rows.length) return false;
    await query(`UPDATE "EventPage" SET "updatedAt" = now() WHERE id = $1`, [id]);
    const sourceState = await currentSourceState(query, id);
    sourceState.routeChange = { operation: 'removed', route: route.rows[0] };
    await appendPageRevision(query, id, owner.rows[0], { changeNote: `Removed URL mapping candidate: ${route.rows[0].path}`, actorId, sourceState });
    return true;
  });
}
