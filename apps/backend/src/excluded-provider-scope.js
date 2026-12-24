/**
 * Excluded TicketsCloud provider: "Музей Гарри Поттера" (СПб, Думская 4).
 *
 * The supplier contract is terminated. The organizer identity is the primary
 * key; historical rows without provider metadata fall back only to verified
 * exact identities (old Event id, archived product ids, or the exact museum
 * venue/city pair). A title alone is never enough to identify the organizer.
 */

export const EXCLUDED_HP_ORGANIZER_ID = '683ddb43ac9d861c07494608';
export const EXCLUDED_HP_VENUE_ID = 'venue_683e8e0935b8fc7a60f565d3';
export const EXCLUDED_HP_CITY_ID = 'city_498817';
export const EXCLUDED_HP_OLD_EVENT_ID = 'evt_6a568f4808c10ea61b06df62';
export const EXCLUDED_HP_OLD_EXTERNAL_ID = '6a568f4808c10ea61b06df62';
export const EXCLUDED_HP_PARENT_PRODUCT_ID = '6a568c1342dd22af7c657577';
export const EXCLUDED_HP_MERGE_GROUP_KEY = 'harry-potter-spb';

/** Verified public venue slugs for the excluded SPB museum (exact match only). */
export const EXCLUDED_HP_VENUE_SHORT_SLUG = 'muzei-garri-pottera';
export const EXCLUDED_HP_VENUE_DB_SLUG = 'muzei-garri-pottera-683e8e0935b8fc7a60f565d3';
export const EXCLUDED_HP_VENUE_PUBLIC_SLUGS = Object.freeze([
  EXCLUDED_HP_VENUE_SHORT_SLUG,
  EXCLUDED_HP_VENUE_DB_SLUG,
]);

/** Verified TicketsCloud parent/product ids from the archived admission inventory. */
export const EXCLUDED_HP_KNOWN_PRODUCT_IDS = Object.freeze([
  '6a568c1342dd22af7c657577',
  '6a57985cdbd09c2a56d9b928',
  '6a57d115b89ff5768a9c1e5d',
  '6a72a063fdacf08819099ead',
  '6acf80d1b3df7c2d868a9208',
  '6acfc23311a058a3f7ba1c90',
  '6acfcd7d0f00040cb70c79e0',
  '6ad05961ff0552dcd41c7928',
  '6ad06693838d79ad15c32153',
  '6ad072a0efe41bbe68484d18',
  '6aee100c76025f72c1fec4e3',
  '6aee106f6d25914db4ed66ea',
  '6aee11c32924ae2967195cc7',
  '6aee1380255802e6eb48f105',
  '6aee13d7906dbff706435f39',
  '6aee1416255802e6eb48f120',
  '6afb72b1f1d6e9269178ac1e',
  '6afb73928ff5a176ef82e2a7',
  '6afb73ce756792e7bba9c2e7',
  '6afb749c675b91729158e299',
  '6afb759c60299c0ad6398964',
  '6afb75e03f7b467795ad8b34',
]);

const KNOWN_PRODUCT_SET = new Set(EXCLUDED_HP_KNOWN_PRODUCT_IDS);

/** Verified physical Event external ids (date children and the old problem Event). */
export const EXCLUDED_HP_KNOWN_EXTERNAL_IDS = Object.freeze([
  EXCLUDED_HP_OLD_EXTERNAL_ID,
  '6afb76f75f0a687088c3c512',
  '6aee10d5739d800af6878035',
  '6afb76b1ed0b8569488a4691',
  '6aee1446c82263a430878f05',
  '6afb756d3caa6c5900c3c4b0',
  '6aee11f8291f73eb20877b53',
  '6acfc2d448ee7d8885f48cf0',
  '6afb76a9ed0b8569488a45e9',
  '6aee10d2739d800af6877ff5',
  '6aee197d402fc315ef878da7',
  '6aee1a21a960e2628a8792f7',
]);

const KNOWN_EXTERNAL_SET = new Set(EXCLUDED_HP_KNOWN_EXTERNAL_IDS);

function normalizedId(value) {
  return String(value == null ? '' : value).trim().toLowerCase().replace(/^evt_/i, '');
}

function normalizedGroupKey(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

/**
 * @typedef {Object} ExcludedProviderSourceLink
 * @property {string|null} [sourceId]
 * @property {string|null} [sourceCode]
 * @property {string|null} [externalId]
 * @property {string|null} [metaExternalId]
 * @property {string|null} [organizerId]
 */

/**
 * @typedef {Object} ExcludedProviderEventIdentity
 * @property {string|null} [eventId]
 * @property {string|null} [title] documented only; title alone never identifies the excluded organizer
 * @property {string|null} [venueId]
 * @property {string|null} [cityId]
 * @property {string|null} [mergeGroupKey]
 * @property {string|null} [venuePageStatus]
 * @property {readonly ExcludedProviderSourceLink[]} [sourceLinks]
 */

/** @param {ExcludedProviderSourceLink} link */
export function isTicketscloudSourceLink(link) {
  const sourceId = String(link && link.sourceId || '').trim();
  const sourceCode = String(link && link.sourceCode || '').trim().toUpperCase();
  return sourceId === 'src_ticketscloud' || sourceCode === 'TICKETSCLOUD';
}

/**
 * @param {string|null|undefined} value
 * @returns {boolean}
 */
export function isExcludedHpVenueId(value) {
  return String(value == null ? '' : value).trim().toLowerCase() === EXCLUDED_HP_VENUE_ID;
}

/**
 * Exact public slug check for the excluded supplier venue.
 * Novosibirsk "Хогвартс Холл" shares the title prefix but never these slugs.
 *
 * @param {string|null|undefined} value
 * @returns {boolean}
 */
export function isExcludedHpVenuePublicSlug(value) {
  const slug = String(value == null ? '' : value).trim().toLowerCase();
  if (!slug) return false;
  if (slug === EXCLUDED_HP_VENUE_ID) return true;
  return EXCLUDED_HP_VENUE_PUBLIC_SLUGS.includes(slug);
}

/**
 * Pure supplier exclusion decision. Explicit different organizer metadata wins
 * over the venue fallback; a title is intentionally not part of the decision.
 *
 * @param {ExcludedProviderEventIdentity | null | undefined} event
 * @returns {boolean}
 */
export function isExcludedHpProviderEvent(event) {
  if (!event) return false;
  const links = Array.isArray(event.sourceLinks) ? event.sourceLinks : [];
  const tcLinks = links.filter(isTicketscloudSourceLink);
  const organizerIds = [...new Set(
    tcLinks
      .map((link) => String(link && link.organizerId || '').trim().toLowerCase())
      .filter(Boolean),
  )];
  if (organizerIds.includes(EXCLUDED_HP_ORGANIZER_ID)) return true;
  // A live metadata row for a different organizer proves another provider.
  if (organizerIds.length > 0) return false;

  if (normalizedId(event.eventId) === EXCLUDED_HP_OLD_EXTERNAL_ID) return true;
  for (const link of tcLinks) {
    if (KNOWN_EXTERNAL_SET.has(normalizedId(link.externalId))) return true;
    if (KNOWN_PRODUCT_SET.has(normalizedId(link.metaExternalId))) return true;
  }

  const exactVenue = String(event.venueId || '') === EXCLUDED_HP_VENUE_ID
    && String(event.cityId || '') === EXCLUDED_HP_CITY_ID;
  if (!exactVenue) return false;
  // Historical records may lack organizer metadata. Exact venue+city is the
  // verified museum location; keep explicitly non-TicketsCloud events (e.g.
  // another supplier at the same address) untouched.
  if (tcLinks.length > 0 || links.length === 0) return true;
  if (normalizedGroupKey(event.mergeGroupKey) === EXCLUDED_HP_MERGE_GROUP_KEY) return true;
  return false;
}

/**
 * Catalog/session-level check (no DB lookup). Sessions from another provider
 * at the same address stay public; the excluded TicketsCloud supplier and the
 * merged museum card are removed permanently rather than behind an env flag.
 *
 * @param {Record<string, any>} session
 * @returns {boolean}
 */
export function isExcludedHpProviderCatalogSession(session) {
  if (!session) return false;
  const provider = String(session.purchaseProvider || session.offerSourceCode || '').trim().toUpperCase();
  const groupKey = normalizedGroupKey(session.groupKey);
  if (provider === 'TEPLOHOD' || groupKey.startsWith('teplohod')) return false;

  const venueId = String(session.venueId || '');
  const cityId = String(session.cityId || '');
  if (venueId === EXCLUDED_HP_VENUE_ID && (!cityId || cityId === EXCLUDED_HP_CITY_ID)) return true;
  if (
    groupKey.includes(`merge|${EXCLUDED_HP_MERGE_GROUP_KEY}|`) &&
    (!venueId || venueId === EXCLUDED_HP_VENUE_ID) &&
    (!cityId || cityId === EXCLUDED_HP_CITY_ID)
  ) return true;
  if (groupKey.includes(EXCLUDED_HP_PARENT_PRODUCT_ID)) return true;
  if (EXCLUDED_HP_KNOWN_PRODUCT_IDS.some((id) => groupKey.includes(id))) return true;

  const ids = [
    ...(Array.isArray(session.groupEventIds) ? session.groupEventIds : []),
    session.id,
  ].map(normalizedId);
  if (ids.some((id) => KNOWN_EXTERNAL_SET.has(id))) return true;
  return false;
}


/**
 * Load minimal event/link/provider-metadata rows and return excluded event ids.
 * One query for all requested ids; used before heavy Event hydration and in
 * sync/admin/public read paths.
 *
 * @param {(sql: string, params: unknown[]) => Promise<Array<Record<string, any>>>} queryRows
 * @param {readonly string[]} eventIds
 * @returns {Promise<Set<string>>}
 */
export async function loadExcludedHpEventIds(queryRows, eventIds) {
  const ids = [...new Set((eventIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return new Set();
  const rows = await queryRows(
    `SELECT e.id AS "eventId", e."venueId", e."primaryCityId" AS "cityId",
            o."mergeGroupKey", v."pageStatus"::text AS "venuePageStatus",
            sl."sourceId", src.code::text AS "sourceCode",
            sl."externalId", sl."metaExternalId",
            meta.payload->>'organizerId' AS "organizerId"
       FROM "Event" e
       LEFT JOIN "EventOverride" o ON o."eventId" = e.id
       LEFT JOIN "Venue" v ON v.id = e."venueId"
       LEFT JOIN "EventSourceLink" sl ON sl."eventId" = e.id
       LEFT JOIN "Source" src ON src.id = sl."sourceId"
       LEFT JOIN "RawImportRecord" meta
         ON meta."sourceId" = sl."sourceId"
        AND meta."entityType" = 'event_provider_metadata'
        AND meta."externalId" = sl."externalId"
      WHERE e.id = ANY($1::text[])`,
    [ids],
  );
  /** @type {Map<string, ExcludedProviderEventIdentity & { sourceLinks: ExcludedProviderSourceLink[] }>} */
  const events = new Map();
  for (const row of rows || []) {
    const eventId = String(row.eventId || '');
    if (!eventId) continue;
    const current = events.get(eventId) || {
      eventId,
      venueId: row.venueId == null ? null : String(row.venueId),
      cityId: row.cityId == null ? null : String(row.cityId),
      mergeGroupKey: row.mergeGroupKey == null ? null : String(row.mergeGroupKey),
      venuePageStatus: row.venuePageStatus == null ? null : String(row.venuePageStatus),
      sourceLinks: [],
    };
    if (row.sourceId != null) {
      current.sourceLinks.push({
        sourceId: row.sourceId == null ? null : String(row.sourceId),
        sourceCode: row.sourceCode == null ? null : String(row.sourceCode),
        externalId: row.externalId == null ? null : String(row.externalId),
        metaExternalId: row.metaExternalId == null ? null : String(row.metaExternalId),
        organizerId: row.organizerId == null ? null : String(row.organizerId),
      });
    }
    events.set(eventId, current);
  }
  const excluded = new Set();
  for (const [eventId, event] of events) {
    if (isExcludedHpProviderEvent(event)) excluded.add(eventId);
  }
  return excluded;
}

/**
 * Filter EventPage rows whose every linked event belongs to the excluded
 * supplier (a mixed page with another provider's active event is kept).
 *
 * @param {(sql: string, params: unknown[]) => Promise<Array<Record<string, any>>>} queryRows
 * @param {ReadonlyArray<{ slug: string; eventIds?: readonly string[] | null }>} pages
 * @returns {Promise<Set<string>>}
 */
export async function loadExcludedHpEventPageSlugs(queryRows, pages) {
  const rows = Array.isArray(pages) ? pages : [];
  const eventIds = [...new Set(rows.flatMap((page) => (page.eventIds || []).map(String)))];
  if (!eventIds.length) return new Set();
  const excludedEvents = await loadExcludedHpEventIds(queryRows, eventIds);
  const slugs = new Set();
  for (const page of rows) {
    const linked = [...new Set((page.eventIds || []).map(String))];
    if (linked.length && linked.every((eventId) => excludedEvents.has(eventId))) {
      slugs.add(String(page.slug || ''));
    }
  }
  slugs.delete('');
  return slugs;
}

/**
 * Prisma/pg adapters keep the guard usable from the typed pool and legacy DAL.
 * @param {{ $queryRawUnsafe: (sql: string, ...params: any[]) => Promise<any> }} prismaClient
 */
export function createPrismaExclusionQuery(prismaClient) {
  return async (sql, params) => prismaClient.$queryRawUnsafe(sql, ...params);
}

/** @param {{ query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }} db */
export function createPgExclusionQuery(db) {
  return async (sql, params) => {
    const result = await db.query(sql, params);
    return result.rows || [];
  };
}

