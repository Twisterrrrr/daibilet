import { prisma } from '@daibilet/db';
import { empty, raw, sql } from '@daibilet/db/sql';
import { ACTIVE_SESSION_SQL, PUBLIC_SALES_BLOCKED_STATUS_SQL } from './catalog-availability.js';
import { publicVenueSlug } from './public-venue-read.js';
import { matchSearchGeoHits } from './search-geo.js';
import { expandSearchQuery } from './search-synonyms.js';
import { formatPublicVenueTitle, isFortressComplexName } from './venue-normalize.js';
import {
  collapsePublicSearchVenueRows,
  isMuseumLikeSearchVenue,
  searchVenueTextKey,
} from './public-search-venues.ts';
import { collapsePublicSearchEventRows, publicSearchEventHref } from './public-search-events.ts';
import { resolveEventPageSlugsForEventIds } from './public-event-page-links.ts';
import {
  createPrismaExclusionQuery,
  loadExcludedHpEventIds,
  loadExcludedHpEventPageSlugs,
} from './excluded-provider-scope.js';

const LANDING_CATEGORY_PATH: Record<string, string> = {
  'river-cruises': 'rechnye-progulki',
  'bus-tours': 'avtobusnye-ekskursii',
  'river-party': 'vecherinki-na-teplohode',
  standup: 'stendap-i-yumor',
  'family-kids': 'detyam-i-semyam',
  'concerts-genre': 'kontserty',
  'active-sport': 'aktivnyj-otdyh',
  'walking-tours': 'peshie-ekskursii',
  'country-tours': 'zagorodnye-ekskursii',
  exhibitions: 'vystavki-i-muzei',
  'unusual-theatres': 'neobychnye-teatry',
  excursions: 'ekskursii',
  rooftops: 'progulki-po-krysham',
  'new-year': 'novyj-god',
  'salute-9-may': 'salut-9-maya',
};

const CITY_SCOPED_LANDING_PATH: Record<string, { city: string; topic: string }> = {
  'bridges-night': { city: 'saint-petersburg', topic: 'night-bridges' },
  'spb-yards': { city: 'saint-petersburg', topic: 'spb-yards' },
  'moscow-dinner-boat': { city: 'moscow', topic: 'dinner-boat' },
  'moscow-museums': { city: 'moscow', topic: 'moscow-museums' },
  'moscow-city-day': { city: 'moscow', topic: 'den-goroda' },
  planetarium: { city: 'moscow', topic: 'planetarium' },
};

function landingSearchHref(slug: string): string {
  const scoped = CITY_SCOPED_LANDING_PATH[slug];
  if (scoped) return `/${scoped.city}/${scoped.topic}`;
  const category = LANDING_CATEGORY_PATH[slug] || slug;
  return `/${category}`;
}

export type PublicSearchItem = {
  type: 'event' | 'venue' | 'article' | 'city' | 'landing' | 'suburb';
  label: string;
  sublabel: string;
  href: string;
  imageUrl: string | null;
};

export type PublicSearchDto = {
  generatedAt: string;
  query: string;
  items: PublicSearchItem[];
};

type TrgmRow = {
  id: string;
  slug: string;
  eventPageSlug?: string | null;
  title: string;
  score?: number;
  city?: string | null;
  venue?: string | null;
  imageUrl?: string | null;
  kind?: string | null;
};

export type PublicSearchResultsDto = {
  generatedAt: string;
  query: string;
  city: string | null;
  type: 'all' | 'events' | 'venues' | 'articles' | 'cities' | 'collections';
  page: number;
  pageSize: number;
  sections: Record<string, { items: PublicSearchItem[]; hasMore: boolean }>;
};

const CITY_CARD_SLUGS = new Set([
  'moscow',
  'saint-petersburg',
  'sankt-peterburg',
  'kazan',
  'ekaterinburg',
  'sochi',
  'novosibirsk',
  'nizhny-novgorod',
  'kaliningrad',
  'krasnodar',
  'krasnoyarsk',
  'perm',
  'samara',
  'vladivostok',
  'voronezh',
  'yaroslavl',
  'rostov-na-donu',
]);

function cityCardImage(slug: string): string | null {
  const key = slug === 'sankt-peterburg' ? 'saint-petersburg' : slug;
  if (!CITY_CARD_SLUGS.has(key)) return null;
  return `/images/cities/${key}.png`;
}

function likePattern(term: string): string {
  return `%${term.replace(/[%_\\]/g, '')}%`;
}

function mapPublicSearchVenueItem(row: TrgmRow): PublicSearchItem {
  const title = String(formatPublicVenueTitle(row.title) || row.title || '').trim();
  const kind = String(row.kind || '').toUpperCase();
  const museumLike = isMuseumLikeSearchVenue(kind, title);
  const fortressMuseum = isFortressComplexName(title) && museumLike;
  const isLocation =
    !museumLike &&
    !fortressMuseum &&
    (kind.includes('PIER') ||
      kind.includes('OUTDOOR') ||
      kind === 'BUS' ||
      kind === 'PARK' ||
      kind === 'MONUMENT' ||
      kind === 'ATTRACTION' ||
      kind === 'SPORT_ACTIVITY_SPACE');
  const slug = publicVenueSlug(row.slug, title, row.id) || row.slug;
  return {
    type: 'venue',
    label: title,
    sublabel: row.city || '',
    href: isLocation ? `/locations/${slug}` : `/venues/${slug}`,
    imageUrl: row.imageUrl || null,
  };
}

/**
 * Header search: geo hubs/suburbs first, then pg_trgm events/venues and landings.
 * Avoids hydrating the full public catalog session list per keystroke.
 */
export async function buildPublicSearchDto(
  searchParams: URLSearchParams,
): Promise<PublicSearchDto> {
  const rawQ = String(searchParams.get('q') || '').trim();
  const q = rawQ.toLowerCase();
  if (q.length < 2) {
    return { generatedAt: new Date().toISOString(), query: q, items: [] };
  }

  const cityFilter = String(searchParams.get('city') || '').trim().toLowerCase();
  const terms = expandSearchQuery(q);
  const primary = terms[0] || q;
  const like = likePattern(primary);
  const geoHits = matchSearchGeoHits(terms, 2);

  const items: PublicSearchItem[] = [];
  const seen = new Set<string>();
  const push = (item: PublicSearchItem, key: string) => {
    if (seen.has(key) || items.length >= 8) return;
    seen.add(key);
    items.push(item);
  };

  for (const hit of geoHits) {
    push(
      {
        type: hit.kind === 'suburb' ? 'suburb' : 'city',
        label: hit.label,
        sublabel: hit.sublabel,
        href: hit.href,
        imageUrl: cityCardImage(hit.slug),
      },
      `${hit.kind}:${hit.label}`,
    );
  }

  const [eventRows, venues, landings, articles] = await Promise.all([
    searchEventsTrgm(primary, like, cityFilter, 24),
    searchVenuesTrgm(primary, like, cityFilter, 4),
    searchLandingsIlike(terms, 3),
    prisma.article.findMany({
      where: {
        status: 'PUBLISHED',
        OR: terms.flatMap((term) => [
          { title: { contains: term, mode: 'insensitive' as const } },
          { excerpt: { contains: term, mode: 'insensitive' as const } },
        ]),
        AND: [{ OR: [{ publishedAt: null }, { publishedAt: { lte: new Date() } }] }],
      },
      select: { slug: true, title: true, excerpt: true, coverImageUrl: true, authorName: true },
      orderBy: [{ isFeatured: 'desc' }, { publishedAt: 'desc' }, { title: 'asc' }],
      take: 3,
    }),
  ]);
  const events = collapsePublicSearchEventRows(
    await attachEventPageSlugs(eventRows),
    6,
  );

  for (const row of events) {
    push(
      {
        type: 'event',
        label: row.title,
        sublabel: [row.city, row.venue].filter(Boolean).join(' · '),
        href: publicSearchEventHref(row),
        imageUrl: row.imageUrl || null,
      },
      `event:${row.id}`,
    );
  }

  for (const row of collapsePublicSearchVenueRows(venues)) {
    const item = mapPublicSearchVenueItem(row);
    push(item, `venue:${searchVenueTextKey(item.label)}|${searchVenueTextKey(row.city)}`);
  }

  for (const article of articles) {
    push(
      {
        type: 'article',
        label: article.title,
        sublabel: article.authorName || String(article.excerpt || '').slice(0, 100),
        href: `/blog/${article.slug}`,
        imageUrl: article.coverImageUrl || null,
      },
      `article:${article.slug}`,
    );
  }

  for (const row of landings) {
    push(
      {
        type: 'landing',
        label: row.title,
        sublabel: row.city || 'Подборка',
        href: landingSearchHref(row.slug),
        imageUrl: null,
      },
      `landing:${row.slug}`,
    );
  }

  return {
    generatedAt: new Date().toISOString(),
    query: q,
    items: items.slice(0, 8),
  };
}

/** Full search results for /search. Header autocomplete remains intentionally small. */
export async function buildPublicSearchResultsDto(
  searchParams: URLSearchParams,
): Promise<PublicSearchResultsDto> {
  const rawQ = String(searchParams.get('q') || '').trim();
  const q = rawQ.toLowerCase();
  const rawType = String(searchParams.get('type') || 'all').trim().toLowerCase();
  const allowedTypes = ['all', 'events', 'venues', 'articles', 'cities', 'collections'] as const;
  const type = (allowedTypes as readonly string[]).includes(rawType)
    ? rawType as PublicSearchResultsDto['type']
    : 'all';
  const page = Math.min(20, Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10) || 1));
  const pageSize = 16;
  const city = String(searchParams.get('city') || '').trim().toLowerCase() || null;
  const empty: PublicSearchResultsDto = {
    generatedAt: new Date().toISOString(), query: q, city, type, page, pageSize, sections: {},
  };
  if (q.length < 2) return empty;

  const terms = expandSearchQuery(q).slice(0, 5);
  const primary = terms[0] || q;
  const like = likePattern(primary);
  const offset = (page - 1) * pageSize;
  const take = offset + pageSize + 1;
  const requested = (key: PublicSearchResultsDto['type']) => type === 'all' || type === key;
  const sections: PublicSearchResultsDto['sections'] = {};

  if (requested('cities')) {
    const hits = matchSearchGeoHits(terms, type === 'all' ? 6 : take);
    const geoItems: PublicSearchItem[] = hits.map((hit) => ({
      type: hit.kind === 'suburb' ? 'suburb' : 'city',
      label: hit.label,
      sublabel: hit.sublabel,
      href: hit.href,
      imageUrl: cityCardImage(hit.slug),
    }));
    const pageItems = type === 'all' ? geoItems.slice(0, 6) : geoItems.slice(offset, offset + pageSize);
    sections.cities = { items: pageItems, hasMore: type === 'all' ? geoItems.length > 6 : geoItems.length > offset + pageSize };
  }

  if (requested('events')) {
    const eventCandidateLimit = type === 'all' ? 80 : Math.min(take * 4, 400);
    const eventRows = await searchEventsTrgm(primary, like, city || '', eventCandidateLimit);
    const events = collapsePublicSearchEventRows(
      await attachEventPageSlugs(eventRows),
      take,
    );
    const eventItems: PublicSearchItem[] = events.map((row) => ({
      type: 'event',
      label: row.title,
      sublabel: [row.city, row.venue].filter(Boolean).join(' · '),
      href: publicSearchEventHref(row),
      imageUrl: row.imageUrl || null,
    }));
    sections.events = {
      items: type === 'all' ? eventItems.slice(0, 8) : eventItems.slice(offset, offset + pageSize),
      hasMore: type === 'all'
        ? eventItems.length > 8 || eventRows.length >= eventCandidateLimit
        : eventItems.length > offset + pageSize || eventRows.length >= eventCandidateLimit,
    };
  }

  if (requested('venues')) {
    const venueRows = await searchVenuesTrgm(primary, like, city || '', type === 'all' ? 20 : take);
    const venueItems = collapsePublicSearchVenueRows(venueRows).map(mapPublicSearchVenueItem);
    sections.venues = {
      items: type === 'all' ? venueItems.slice(0, 8) : venueItems.slice(offset, offset + pageSize),
      hasMore: type === 'all' ? venueItems.length > 8 : venueItems.length > offset + pageSize,
    };
  }

  if (requested('articles')) {
    const searchOr = terms.flatMap((term) => [
      { title: { contains: term, mode: 'insensitive' as const } },
      { excerpt: { contains: term, mode: 'insensitive' as const } },
      { slug: { contains: term, mode: 'insensitive' as const } },
    ]);
    const cityWhere = city && city !== 'all' ? {
      OR: [
        { citySlug: { equals: city, mode: 'insensitive' as const } },
        { city: { slug: { equals: city, mode: 'insensitive' as const } } },
        { city: { title: { equals: city, mode: 'insensitive' as const } } },
      ],
    } : {};
    const articles = await prisma.article.findMany({
      where: {
        status: 'PUBLISHED',
        AND: [cityWhere, { OR: searchOr }],
        OR: [{ publishedAt: null }, { publishedAt: { lte: new Date() } }],
      },
      select: {
        slug: true, title: true, excerpt: true, coverImageUrl: true,
        citySlug: true, city: { select: { title: true } },
        articleType: true, authorName: true, publishedAt: true,
      },
      orderBy: [{ isFeatured: 'desc' }, { publishedAt: 'desc' }, { title: 'asc' }],
      take: type === 'all' ? 10 : take,
    });
    const articleItems: PublicSearchItem[] = articles.map((article) => ({
      type: 'article',
      label: article.title,
      sublabel: [article.articleType, article.city?.title || article.citySlug, article.authorName].filter(Boolean).join(' · ')
        || String(article.excerpt || '').slice(0, 120),
      href: `/blog/${article.slug}`,
      imageUrl: article.coverImageUrl || null,
    }));
    sections.articles = {
      items: type === 'all' ? articleItems.slice(0, 6) : articleItems.slice(offset, offset + pageSize),
      hasMore: type === 'all' ? articleItems.length > 6 : articleItems.length > offset + pageSize,
    };
  }

  if (requested('collections')) {
    const rows = await searchLandingsIlike(terms, type === 'all' ? 10 : take);
    const items: PublicSearchItem[] = rows.map((row) => ({
      type: 'landing', label: row.title, sublabel: row.city || 'Подборка',
      href: landingSearchHref(row.slug), imageUrl: null,
    }));
    sections.collections = {
      items: type === 'all' ? items.slice(0, 6) : items.slice(offset, offset + pageSize),
      hasMore: type === 'all' ? items.length > 6 : items.length > offset + pageSize,
    };
  }

  return { ...empty, sections };
}

/** Resolve stable page URLs by Event ID or exact same-city Ticketscloud parent group. */
async function attachEventPageSlugs<T extends TrgmRow>(rows: T[]): Promise<T[]> {
  const ids = [...new Set(rows.map((row) => row.id).filter(Boolean))];
  if (!ids.length) return rows;
  const slugByEventId = await resolveEventPageSlugsForEventIds(ids, {
    query: async (query, params) => ({
      rows: await prisma.$queryRawUnsafe<Array<{ eventId: string; slug: string }>>(query, ...params),
    }),
  }, { publishedOnly: true });
  const slugs = [...new Set([...slugByEventId.values()].filter(Boolean))];
  let excludedPageSlugs = new Set<string>();
  if (slugs.length) {
    try {
      const pages = await prisma.$queryRawUnsafe<Array<{ slug: string; eventIds: string[] }>>(
        `SELECT page.slug,
                ARRAY(
                  SELECT link."eventId" FROM "EventPageEvent" link
                  WHERE link."eventPageId" = page.id
                ) AS "eventIds"
           FROM "EventPage" page
          WHERE page.slug = ANY($1::text[])`,
        slugs,
      );
      excludedPageSlugs = await loadExcludedHpEventPageSlugs(
        createPrismaExclusionQuery(prisma),
        pages.map((page) => ({ slug: page.slug, eventIds: page.eventIds })),
      );
    } catch {
      // EventPage migration may be absent during a rolling deploy.
    }
  }
  return rows.map((row) => {
    const slug = slugByEventId.get(row.id) ?? null;
    return { ...row, eventPageSlug: slug && !excludedPageSlugs.has(slug) ? slug : null };
  });
}

/**
 * Align header search with `/events/[slug]` saleable gate (`hasUpcomingOrOpenSchedule`):
 * past / wide-lifetime-only rows must not deep-link to pages that return null → 404.
 */
async function searchEventsTrgm(
  term: string,
  like: string,
  cityFilter: string,
  limit: number,
): Promise<TrgmRow[]> {

  const city = cityFilter && cityFilter !== 'all'
    ? sql`and (lower(c.title) like ${'%'+cityFilter+'%'} or lower(c.slug) = ${cityFilter})`
    : empty;
  const hasTicketscloudWidget = Boolean(process.env.TICKETSCLOUD_WIDGET_TOKEN || process.env.TC_WIDGET_TOKEN);
  const query = (useTrgm: boolean) => prisma.$queryRaw<TrgmRow[]>(sql`
    select e.id, e.slug, e.title, e."imageUrl", c.title as city, v.title as venue,
      ${useTrgm ? sql`greatest(similarity(lower(e.title), ${term}),
        case when lower(e.title) like ${like} then 0.45 else 0 end)` : sql`0.4`}::float8 as score
    from "Event" e
    left join "City" c on c.id = e."primaryCityId"
    left join "Venue" v on v.id = e."venueId"
    where e.status not in ('HIDDEN', 'DRAFT')
      and lower(coalesce(e."sourceStatus", '')) not in (${raw(PUBLIC_SALES_BLOCKED_STATUS_SQL)})
      and (e.kind <> 'OPEN_DATE' or e."openDateValidTo" is null or e."openDateValidTo" >= now())
      and exists (
        select 1 from "EventSession" session
        where session."eventId" = e.id
          and (
            ${raw(ACTIVE_SESSION_SQL)}
            or (
              session."isActive" is not false and session."cancelledAt" is null
              and lower(coalesce(session."sourceStatus", '')) not in (${raw(PUBLIC_SALES_BLOCKED_STATUS_SQL)})
              and (e.kind = 'OPEN_DATE' or lower(coalesce(session."sourceStatus", '')) in ('open_date', 'widget'))
            )
          )
      )
      and (
        exists (
          select 1 from "EventOffer" o where o."eventId" = e.id and o.active is not false
            and (nullif(trim(o."widgetUrl"), '') is not null or nullif(trim(o."deeplinkUrl"), '') is not null)
        )
        or exists (
          select 1 from "EventSourceLink" link join "Source" source on source.id = link."sourceId"
          where link."eventId" = e.id
            and (source.code::text = 'TEPLOHOD' and link."externalId" ~ '^(tep-)?[0-9]+$'
              or ${hasTicketscloudWidget} and source.code::text = 'TICKETSCLOUD' and nullif(trim(link."externalId"), '') is not null)
        )
      )
      and (lower(e.title) like ${like} ${useTrgm ? sql`or lower(e.title) % ${term}` : empty})
      ${city}
    order by score desc, e.title asc, e.id asc
    limit ${limit}
  `);
  try {
    return await filterExcludedHpSearchRows(await query(true));
  } catch {
    // An installation without pg_trgm still uses the same public availability gate.
    return filterExcludedHpSearchRows(await query(false));
  }
}

async function filterExcludedHpSearchRows<T extends TrgmRow>(rows: T[]): Promise<T[]> {
  if (!rows.length) return rows;
  try {
    const excludedHp = await loadExcludedHpEventIds(
      createPrismaExclusionQuery(prisma),
      rows.map((row) => row.id),
    );
    return excludedHp.size ? rows.filter((row) => !excludedHp.has(row.id)) : rows;
  } catch {
    // Rolling deploy without EventSourceLink/RawImportRecord migrations.
    return rows;
  }
}

async function searchVenuesTrgm(
  term: string,
  like: string,
  cityFilter: string,
  limit: number,
): Promise<TrgmRow[]> {
  try {
    if (cityFilter && cityFilter !== 'all') {
      return await prisma.$queryRaw<TrgmRow[]>`
        select
          v.id,
          v.slug,
          v.title,
          v."heroImageUrl" as "imageUrl",
          v.kind::text as kind,
          c.title as city,
          greatest(
            similarity(lower(v.title), ${term}),
            case when lower(v.title) like ${like} then 0.45 else 0 end
          )::float8 as score
        from "Venue" v
        left join "City" c on c.id = v."cityId"
        where v."pageStatus" <> 'HIDDEN'
          and (
            lower(v.title) % ${term}
            or lower(v.title) like ${like}
          )
          and (
            lower(coalesce(c.title, '')) = ${cityFilter}
            or lower(coalesce(c.slug, '')) = ${cityFilter}
            or lower(coalesce(c.title, '')) like ${'%' + cityFilter + '%'}
          )
        order by score desc, v.title asc
        limit ${limit}
      `;
    }

    return await prisma.$queryRaw<TrgmRow[]>`
      select
        v.id,
        v.slug,
        v.title,
        v."heroImageUrl" as "imageUrl",
        v.kind::text as kind,
        c.title as city,
        greatest(
          similarity(lower(v.title), ${term}),
          case when lower(v.title) like ${like} then 0.45 else 0 end
        )::float8 as score
      from "Venue" v
      left join "City" c on c.id = v."cityId"
      where v."pageStatus" <> 'HIDDEN'
        and (
          lower(v.title) % ${term}
          or lower(v.title) like ${like}
        )
      order by score desc, v.title asc
      limit ${limit}
    `;
  } catch {
    return searchVenuesIlikeFallback(like, cityFilter, limit);
  }
}

async function searchVenuesIlikeFallback(
  like: string,
  cityFilter: string,
  limit: number,
): Promise<TrgmRow[]> {
  const needle = like.replace(/%/g, '');
  const rows = await prisma.venue.findMany({
    where: {
      pageStatus: { not: 'HIDDEN' },
      title: { contains: needle, mode: 'insensitive' },
      ...(cityFilter && cityFilter !== 'all'
        ? {
            city: {
              OR: [
                { title: { equals: cityFilter, mode: 'insensitive' } },
                { slug: { equals: cityFilter, mode: 'insensitive' } },
                { title: { contains: cityFilter, mode: 'insensitive' } },
              ],
            },
          }
        : {}),
    },
    select: {
      id: true,
      slug: true,
      title: true,
      heroImageUrl: true,
      kind: true,
      city: { select: { title: true } },
    },
    take: limit,
    orderBy: { title: 'asc' },
  });
  return rows.map((row: {
    id: string;
    slug: string;
    title: string;
    heroImageUrl: string | null;
    kind: string;
    city: { title: string } | null;
  }) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    score: 0.4,
    city: row.city?.title ?? null,
    imageUrl: row.heroImageUrl,
    kind: String(row.kind),
  }));
}

async function searchLandingsIlike(terms: string[], limit: number): Promise<TrgmRow[]> {
  const or = terms.flatMap((term) => [
    { title: { contains: term, mode: 'insensitive' as const } },
    { slug: { contains: term, mode: 'insensitive' as const } },
    { heroTitle: { contains: term, mode: 'insensitive' as const } },
  ]);
  const rows = await prisma.landing.findMany({
    where: {
      isActive: true,
      OR: or,
    },
    select: {
      id: true,
      slug: true,
      title: true,
      city: { select: { title: true } },
    },
    take: limit,
    orderBy: { sortOrder: 'asc' },
  });
  return rows.map((row: { id: string; slug: string; title: string; city: { title: string } | null }) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    score: 0.45,
    city: row.city?.title ?? null,
  }));
}
