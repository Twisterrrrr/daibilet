import type { Prisma, VenueKind } from '@daibilet/db';
import { prisma } from '@daibilet/db';

export type VenueCaptureReader = Pick<Prisma.TransactionClient, 'venue' | 'city' | '$queryRaw' | '$queryRawUnsafe'>;
import { join } from '@daibilet/db/sql';

import { isUsableCatalogImageUrl, pickFirstUsableEventImageUrl } from './event-image-url.js';
import { CONTENT_PLACE_DB_KINDS } from './public-venue-hub-gate.js';

/** Non-draft / non-hidden events for venue list tiles (no session hydrate). */
export const ACTIVE_VENUE_EVENT_WHERE = {
  status: { notIn: ['HIDDEN', 'DRAFT'] },
} as const satisfies Prisma.EventWhereInput;

/**
 * Strip TC date/time prefixes so recurring slots collapse to one product title.
 * Mirrors catalog group-title normalization used for afisha cards.
 */
function sqlNormalizedEventTitle(column = 'e.title'): string {
  return `lower(trim(regexp_replace(
    regexp_replace(
      regexp_replace(
        coalesce(${column}, ''),
        '^\\d{1,2}[./]\\d{1,2}(?:[./]\\d{2,4})?(?:\\s*(?:,\\s*|\\s+в\\s+))?\\d{1,2}:\\d{2}[^\\n]*',
        '',
        'i'
      ),
      '\\s*\\([^)]{2,40}\\)\\s*$',
      '',
      'i'
    ),
    '\\s+',
    ' ',
    'g'
  )))`;
}

export type LeanPublicVenueRow = {
  id: string;
  slug: string;
  name: string;
  title: string;
  editorialTitle: string | null;
  shortDescription: string | null;
  description: string | null;
  heroImageUrl: string | null;
  canonicalPath: string | null;
  city: string;
  cityId: string | null;
  citySlug: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  metroStation: string | null;
  wayToFind: string | null;
  parkingInfo: string | null;
  kind: VenueKind;
  placeType: string | null;
  placeSubtype: string | null;
  isMainPlace: boolean;
  hubTags: string[];
  proposedKind: string;
  pageStatus: string;
  isIndexable: boolean;
  hookFact: string | null;
  events: number;
  /** Distinct logical events with at least one upcoming session. Drives indexability. */
  futureSessionCount?: number;
  stopEventCount?: number;
  waterEvents: number;
  busEvents: number;
  reason: string;
};

const venueListSelect = {
  id: true,
  slug: true,
  title: true,
  editorialTitle: true,
  shortDescription: true,
  description: true,
  heroImageUrl: true,
  canonicalPath: true,
  address: true,
  latitude: true,
  longitude: true,
  metroStation: true,
  wayToFind: true,
  parkingInfo: true,
  hookFact: true,
  kind: true,
  placeType: true,
  placeSubtype: true,
  isMainPlace: true,
  hubTags: true,
  pageStatus: true,
  isIndexable: true,
  cityId: true,
  city: { select: { id: true, title: true, slug: true } },
} as const satisfies Prisma.VenueSelect;

type VenueListRecord = Prisma.VenueGetPayload<{ select: typeof venueListSelect }>;

/** Catalog hub must load the full eligible set - take(500) made hero/chips stuck at 500. */
export const VENUE_LEAN_HUB_MAX = 10_000;
/** Keep IN(...) lists bounded so cold hub rebuild does not monopolize Postgres for 20s+. */
const VENUE_ID_QUERY_CHUNK = 400;

function chunkIds(ids: string[], size = VENUE_ID_QUERY_CHUNK): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

export type VenueEventCounts = {
  /** Distinct logical events, ALL TIME. Kept for sorting/tiles/history. */
  total: number;
  /** Distinct logical events having at least one upcoming session. Drives indexability. */
  future: number;
};

export type PublicVenueCityScope = {
  cityIds: string[];
  cityNames: string[];
  slugPrefixes: string[];
};

/** Small reference list used to resolve legacy/public city aliases before venue reads. */
export async function fetchPublicVenueCityReferences(db: VenueCaptureReader = prisma): Promise<Array<{ id: string; title: string; slug: string }>> {
  return db.city.findMany({
    select: { id: true, title: true, slug: true },
  });
}

/**
 * Count logical products per venue (not EventSession rows / dated TC twins).
 * Prefer EventOverride.mergeGroupKey, else normalized title.
 *
 * Returns both an all-time count and a future-only count. They must not be
 * conflated: the all-time number keeps a venue "non-empty" forever, which is
 * why sitemap and venue detail used to disagree about the same record.
 */
export async function fetchVenueDistinctEventCounts(
  venueIds: string[],
  db: VenueCaptureReader = prisma,
): Promise<Map<string, VenueEventCounts>> {
  const counts = new Map<string, VenueEventCounts>();
  const ids = [...new Set((venueIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return counts;

  const titleExpr = sqlNormalizedEventTitle('raw_title');
  for (const batch of chunkIds(ids)) {
    const placeholders = batch.map((_, i) => `$${i + 1}`).join(', ');
    const distinctRows = await db.$queryRawUnsafe<Array<{ venueId: string; events: number }>>(
      `
        WITH scoped AS MATERIALIZED (
          SELECT e."venueId", e.id,
            NULLIF(TRIM(o."mergeGroupKey"), '') AS merge_key,
            COALESCE(NULLIF(TRIM(o.title), ''), e.title) AS raw_title
          FROM "Event" e
          LEFT JOIN "EventOverride" o ON o."eventId" = e.id
          WHERE e."venueId" IN (${placeholders}) AND e.status NOT IN ('HIDDEN', 'DRAFT')
        ), future_events AS MATERIALIZED (
          SELECT DISTINCT f."eventId"
          FROM "EventSession" f JOIN scoped x ON x.id=f."eventId"
          WHERE f."startsAt" >= now() - interval '15 minutes'
        ), keys AS MATERIALIZED (
          SELECT DISTINCT raw_title FROM scoped WHERE merge_key IS NULL
        ), normalized AS MATERIALIZED (
          SELECT raw_title, NULLIF(${titleExpr}, '') AS normalized_title FROM keys
        ), logical_products AS (
          SELECT s."venueId", COALESCE(s.merge_key,n.normalized_title,s.id) AS logical_key,
            BOOL_OR(f."eventId" IS NOT NULL) AS future
          FROM scoped s
          LEFT JOIN normalized n ON s.merge_key IS NULL AND n.raw_title=s.raw_title
          LEFT JOIN future_events f ON f."eventId"=s.id
          GROUP BY 1, 2
        )
        SELECT "venueId", COUNT(*)::int AS events,
          COUNT(*) FILTER(WHERE future)::int AS "futureSessionCount"
        FROM logical_products GROUP BY "venueId"
      `,
      ...batch,
    );

    for (const row of distinctRows) {
      if (!row.venueId) continue;
      counts.set(row.venueId, {
        total: Number(row.events) || 0,
        future: Number((row as { futureSessionCount?: number }).futureSessionCount) || 0,
      });
    }
  }
  return counts;
}

/** Distinct STOP-linked events per venue (EventVenueRouteItem role=STOP). */
export async function fetchVenueStopEventCounts(
  venueIds: string[],
  db: VenueCaptureReader = prisma,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const ids = [...new Set((venueIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return counts;

  for (const batch of chunkIds(ids)) {
    const placeholders = batch.map((_, i) => `$${i + 1}`).join(', ');
    const rows = await db.$queryRawUnsafe<Array<{ venueId: string; stops: number }>>(
      `
        select
          link."venueId" as "venueId",
          count(distinct link."eventId")::int as stops
        from event_venue_route_items link
        join "Event" e on e.id = link."eventId"
        where link."venueId" in (${placeholders})
          and link.role = 'STOP'::"RouteItemRole"
          and e.status not in ('HIDDEN', 'DRAFT')
        group by link."venueId"
      `,
      ...batch,
    );
    for (const row of rows) {
      if (!row.venueId) continue;
      counts.set(row.venueId, Number(row.stops) || 0);
    }
  }
  return counts;
}

/**
 * Lean venue rows for /venues + /locations catalog tiles.
 * Uses Prisma `select` + `_count` instead of include(events/offers/sessions).
 * Also unions content places (park/monument/museum/…) with PUBLISHED|CANDIDATE
 * so zero-event must-see entities are not dropped by the top-N event sort.
 */
export async function fetchLeanPublicVenueRows(
  limit = VENUE_LEAN_HUB_MAX,
  options: {
    leanText?: boolean;
    q?: string;
    autocomplete?: boolean;
    pierCandidatesOnly?: boolean;
    skipEventCounts?: boolean;
    cityScope?: PublicVenueCityScope;
    requireComplete?: boolean;
  } = {},
  db: VenueCaptureReader = prisma,
): Promise<LeanPublicVenueRow[]> {
  const take = Math.max(1, Math.min(Number(limit) || VENUE_LEAN_HUB_MAX, VENUE_LEAN_HUB_MAX));
  const q = String(options.q || '').trim();
  const skipEventCounts = options.skipEventCounts === true;
  const cityScopeWhere = options.cityScope ? buildVenueCityScopeWhere(options.cityScope) : null;
  const andWhere: Prisma.VenueWhereInput[] = [];
  if (cityScopeWhere) andWhere.push(cityScopeWhere);
  if (options.pierCandidatesOnly) {
    const pierTerms = ['причал','пристан','дебаркадер','набережная'];
    andWhere.push({ OR: [
      { kind: 'PIER' },
      ...pierTerms.flatMap((term) => (['title','editorialTitle'] as const).map((field) =>
        ({ [field]: { contains: term, mode: 'insensitive' as const } }))),
    ] });
  }
  const where: Prisma.VenueWhereInput = {
    pageStatus: { not: 'HIDDEN' },
  };
  if (q) {
    andWhere.push({
      OR: [
        { title: { contains: q, mode: 'insensitive' } },
        { editorialTitle: { contains: q, mode: 'insensitive' } },
        { address: { contains: q, mode: 'insensitive' } },
        { city: { is: { title: { contains: q, mode: 'insensitive' } } } },
      ],
    });
  }
  if (andWhere.length) where.AND = andWhere;

  const contentKinds = [...CONTENT_PLACE_DB_KINDS] as VenueKind[];
  // Full editorial set (SPB/KGD must-see etc.). Former A→Z take:400 dropped
  // titles after «П» (Петропавловская, Спас, Стрелка…) from /locations.
  const contentTake = Math.min(Math.max(take, 500), VENUE_LEAN_HUB_MAX);
  const [rows, contentRows] = await Promise.all([
    db.venue.findMany({
      where,
      select: venueListSelect,
      // Shell keeps _count order for «по афише» ranking; distinct products fill later.
      orderBy: options.autocomplete
        ? [{ title: 'asc' }, { id: 'asc' }]
        : [{ events: { _count: 'desc' } }, { title: 'asc' }, { id: 'asc' }],
      take,
    }),
    q || options.pierCandidatesOnly
      ? Promise.resolve([] as VenueListRecord[])
      : db.venue.findMany({
          where: {
            pageStatus: { in: ['PUBLISHED', 'CANDIDATE'] },
            kind: { in: contentKinds },
            AND: [
              ...(cityScopeWhere ? [cityScopeWhere] : []),
              {
                OR: [
                  { shortDescription: { not: null } },
                  { hookFact: { not: null } },
                  { description: { not: null } },
                ],
              },
            ],
          },
          select: venueListSelect,
          orderBy: [{ title: 'asc' }, { id: 'asc' }],
          take: contentTake,
        }),
  ]);

  // City IDs can be stale on duplicate supplier/editorial rows. Pull exact-title
  // merge-group candidates after the city predicate so canonical event counts
  // and row selection match the global hub. The catalog city filter is applied
  // later, after public-city inference and merge normalization.
  const mergeGroupTitles = options.cityScope && !q && !options.pierCandidatesOnly
    ? [...new Set([...rows, ...contentRows]
        .flatMap((row) => [row.title, row.editorialTitle])
        .map((title) => String(title || '').trim())
        .filter(Boolean))]
    : [];
  const mergeGroupRows = mergeGroupTitles.length
    ? await db.venue.findMany({
        where: {
          pageStatus: { not: 'HIDDEN' },
          OR: [
            { title: { in: mergeGroupTitles } },
            { editorialTitle: { in: mergeGroupTitles } },
          ],
        },
        select: venueListSelect,
        take,
      })
    : [];

  if (options.requireComplete && (rows.length >= take || contentRows.length >= contentTake || mergeGroupRows.length >= take)) {
    throw new Error('PLACES_CAPTURE_ROSTER_MAY_BE_TRUNCATED');
  }
  const byId = new Map<string, VenueListRecord>();
  for (const row of rows as VenueListRecord[]) byId.set(row.id, row);
  for (const row of contentRows as VenueListRecord[]) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }
  for (const row of mergeGroupRows as VenueListRecord[]) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }

  const merged = [...byId.values()];
  if (skipEventCounts) {
    // Progressive /venues paint: cards first, distinct product counts via enrich.
    return merged.map((row) =>
      mapLeanVenueRow(row, options.leanText === true, { total: 0, future: 0 }, 0),
    );
  }
  const ids = merged.map((row) => row.id);
  const [eventCounts, stopCounts] = await Promise.all([
    fetchVenueDistinctEventCounts(ids, db),
    fetchVenueStopEventCounts(ids, db),
  ]);
  return merged.map((row) =>
    mapLeanVenueRow(
      row,
      options.leanText === true,
      eventCounts.get(row.id) || { total: 0, future: 0 },
      stopCounts.get(row.id) || 0,
    ),
  );
}

function buildVenueCityScopeWhere(scope: PublicVenueCityScope): Prisma.VenueWhereInput {
  const clauses: Prisma.VenueWhereInput[] = [];
  if (scope.cityIds.length) clauses.push({ cityId: { in: scope.cityIds } });
  for (const prefix of scope.slugPrefixes) {
    clauses.push({ slug: { startsWith: prefix, mode: 'insensitive' } });
  }
  for (const name of scope.cityNames) {
    for (const field of ['title', 'editorialTitle', 'address'] as const) {
      clauses.push({ [field]: { contains: name, mode: 'insensitive' } });
    }
  }
  return { OR: clauses };
}

function mapLeanVenueRow(
  row: VenueListRecord,
  leanText: boolean,
  eventCounts: VenueEventCounts,
  stopEventCount = 0,
): LeanPublicVenueRow {
  const pageStatus = String(row.pageStatus || 'NONE').toLowerCase();
  const kind = row.kind;
  return {
    id: row.id,
    slug: row.slug,
    name: row.title,
    title: row.title,
    editorialTitle: row.editorialTitle,
    shortDescription: leanText ? null : row.shortDescription,
    description: leanText ? null : row.description,
    heroImageUrl: row.heroImageUrl,
    canonicalPath: row.canonicalPath,
    city: row.city?.title || 'Не указан',
    cityId: row.cityId || row.city?.id || null,
    citySlug: row.city?.slug || null,
    address: row.address,
    latitude: row.latitude,
    longitude: row.longitude,
    metroStation: row.metroStation,
    wayToFind: leanText ? null : row.wayToFind,
    parkingInfo: row.parkingInfo,
    hookFact: leanText ? null : row.hookFact,
    kind,
    placeType: row.placeType,
    placeSubtype: row.placeSubtype,
    isMainPlace: row.isMainPlace,
    hubTags: row.hubTags,
    proposedKind: String(kind || 'OTHER').toLowerCase(),
    pageStatus,
    isIndexable: row.isIndexable,
    events: eventCounts.total,
    // Indexability must read this one: `events` is an all-time count and would
    // keep a venue with only past events marked as indexable.
    futureSessionCount: eventCounts.future,
    ...(stopEventCount > 0 ? { stopEventCount } : {}),
    waterEvents: 0,
    busEvents: 0,
    reason: pageStatus === 'candidate' ? 'кандидат на public-страницу' : 'пока только локация',
  };
}

export type VenueEventFacetCounts = {
  waterCounts: Map<string, number>;
  busCounts: Map<string, number>;
};

/**
 * Lightweight SQL facets for kind inference (pier/bus) without hydrating catalog sessions.
 */
export async function fetchVenueEventFacetCounts(venueIds: string[], db: VenueCaptureReader = prisma): Promise<VenueEventFacetCounts> {
  const waterCounts = new Map<string, number>();
  const busCounts = new Map<string, number>();
  const ids = [...new Set((venueIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return { waterCounts, busCounts };

  for (const batch of chunkIds(ids)) {
    const rows = await db.$queryRaw<Array<{ venueId: string; waterEvents: number; busEvents: number }>>`
      with candidates as materialized (
        select e.id, e."venueId", e.title, e."categoryId", e."primarySubcategoryId"
        from "Event" e
        where e."venueId" in (${join(batch)})
          and e.status not in ('HIDDEN', 'DRAFT')
      ), active_tep as (
        select distinct o."eventId"
        from "EventOffer" o
        join candidates c on c.id = o."eventId"
        where o.active = true and o."sourceCode"::text = 'TEPLOHOD'
      ), grouped as (
        select c."venueId", c.title, c."categoryId", c."primarySubcategoryId",
               count(*) as n, count(t."eventId") as tep
        from candidates c
        left join active_tep t on t."eventId" = c.id
        group by c."venueId", c.title, c."categoryId", c."primarySubcategoryId"
      )
      select e."venueId",
        sum(case when (coalesce(cat.title, '') ~* 'водн|речн|теплоход|катер'
            or coalesce(sub.title, '') ~* 'водн|речн|теплоход|катер'
            or coalesce(e.title, '') ~* 'теплоход|катер|яхт|корабл|судн|лодк|речн|река|канал|круиз|развод.*мост|мост.*развод|прогулк') then e.n else e.tep end)::int as "waterEvents",
        sum(case when (coalesce(cat.title, '') ~* 'автобус|hop.?on|hop.?off|city.?sightseeing|сити.?тур'
            or coalesce(sub.title, '') ~* 'автобус|hop.?on|hop.?off|city.?tour'
            or coalesce(e.title, '') ~* 'автобус|hop.?on|hop.?off|city.?sightseeing|сити.?тур|двухэтажн|садись.?руляй') then e.n else 0 end)::int as "busEvents"
      from grouped e
      left join "Category" cat on cat.id = e."categoryId"
      left join "Subcategory" sub on sub.id = e."primarySubcategoryId"
      group by e."venueId"
    `;

    for (const row of rows) {
      if (!row.venueId) continue;
      waterCounts.set(row.venueId, Number(row.waterEvents) || 0);
      busCounts.set(row.venueId, Number(row.busEvents) || 0);
    }
  }
  return { waterCounts, busCounts };
}

export function applyVenueEventFacetCounts(
  rows: LeanPublicVenueRow[],
  facets: VenueEventFacetCounts,
): LeanPublicVenueRow[] {
  return rows.map((row) => ({
    ...row,
    waterEvents: facets.waterCounts.get(row.id) || 0,
    busEvents: facets.busCounts.get(row.id) || 0,
  }));
}

function isRealPublicHeroCandidate(url: string | null | undefined): boolean {
  // Prefer provider CDN; also accept local /images/events|venues (TC overrides + generated).
  return isUsableCatalogImageUrl(url);
}

/**
 * Lean cover fallbacks for venue tiles: one usable event/override image per venue.
 * Replaces the old `buildActiveVenueEventCounts(...).heroImageFallbacks` path that
 * required hydrating full publicCatalogSessions.
 */
export async function fetchVenueHeroImageFallbacks(
  venueIds: string[],
  db: VenueCaptureReader = prisma,
): Promise<Map<string, string>> {
  const fallbacks = new Map<string, string>();
  const ids = [...new Set((venueIds || []).map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) return fallbacks;

  const rows = await db.$queryRaw<Array<{ venueId: string; imageUrl: string | null }>>`
    select distinct on (e."venueId")
      e."venueId" as "venueId",
      coalesce(nullif(trim(o."imageUrl"), ''), nullif(trim(e."imageUrl"), '')) as "imageUrl"
    from "Event" e
    left join "EventOverride" o on o."eventId" = e.id
    where e."venueId" in (${join(ids)})
      and e.status not in ('HIDDEN', 'DRAFT')
      and coalesce(nullif(trim(o."imageUrl"), ''), nullif(trim(e."imageUrl"), '')) is not null
      and coalesce(nullif(trim(o."imageUrl"), ''), nullif(trim(e."imageUrl"), '')) !~* '^/images/cities/'
      and coalesce(nullif(trim(o."imageUrl"), ''), nullif(trim(e."imageUrl"), '')) !~* 'placeholder\\.gif'
    order by e."venueId", e."updatedAt" desc nulls last, e.id collate "C" asc
  `;

  for (const row of rows) {
    if (!row.venueId || fallbacks.has(row.venueId)) continue;
    const picked = pickFirstUsableEventImageUrl(row.imageUrl);
    if (!picked || !isRealPublicHeroCandidate(picked)) continue;
    fallbacks.set(row.venueId, picked);
  }

  return fallbacks;
}

export type { VenueKind };
