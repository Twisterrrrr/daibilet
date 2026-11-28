import { prisma } from '@daibilet/db';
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
  type: 'event' | 'admission' | 'venue' | 'article' | 'city' | 'landing' | 'suburb';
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
  const context = String(searchParams.get('context') || 'global').trim().toLowerCase() === 'events'
    ? 'events'
    : 'global';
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

  const [eventRows, admissions, venues, landings, articles] = await Promise.all([
    searchEventsTrgm(primary, like, cityFilter, 24),
    searchAdmissions(terms, cityFilter, 4),
    searchVenuesTrgm(primary, like, cityFilter, 4),
    context === 'global' ? searchLandingsIlike(terms, 3) : Promise.resolve([]),
    context === 'global' ? prisma.article.findMany({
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
    }) : Promise.resolve([]),
  ]);
  const events = collapsePublicSearchEventRows(
    (await attachEventPageSlugs(eventRows)).filter((row) => Boolean(row.eventPageSlug)),
    6,
  );

  // Place admission products beside events before the eight-item cap is reached.
  for (const product of admissions) {
    push(mapPublicSearchAdmissionItem(product), `admission:${product.id}`);
  }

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
    const [eventRows, admissions] = await Promise.all([
      searchEventsTrgm(primary, like, city || '', eventCandidateLimit),
      searchAdmissions(terms, city || '', type === 'all' ? 8 : take),
    ]);
    const events = collapsePublicSearchEventRows(
      (await attachEventPageSlugs(eventRows)).filter((row) => Boolean(row.eventPageSlug)),
      take,
    );
    const eventItems: PublicSearchItem[] = events.map((row) => ({
      type: 'event',
      label: row.title,
      sublabel: [row.city, row.venue].filter(Boolean).join(' · '),
      href: publicSearchEventHref(row),
      imageUrl: row.imageUrl || null,
    }));
    const admissionItems = admissions.map(mapPublicSearchAdmissionItem);
    const catalogItems = [
      ...eventItems.slice(0, 4),
      ...admissionItems,
      ...eventItems.slice(4),
    ];
    sections.events = {
      items: type === 'all' ? catalogItems.slice(0, 8) : catalogItems.slice(offset, offset + pageSize),
      hasMore: type === 'all'
        ? catalogItems.length > 8 || eventRows.length >= eventCandidateLimit
        : catalogItems.length > offset + pageSize || eventRows.length >= eventCandidateLimit,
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
  });
  return rows.map((row) => ({ ...row, eventPageSlug: slugByEventId.get(row.id) ?? null }));
}

function searchAdmissions(terms: string[], cityFilter: string, limit: number) {
  const now = new Date();
  return prisma.admissionProduct.findMany({
    where: {
      status: 'PUBLISHED',
      isIndexable: true,
      purchaseFlow: 'PLATFORM',
      supplier: { is: { status: 'ACTIVE' } },
      AND: [
        { OR: [{ salesStartsAt: null }, { salesStartsAt: { lte: now } }] },
        { OR: [{ salesEndsAt: null }, { salesEndsAt: { gte: now } }] },
        { OR: [{ validFrom: null }, { validFrom: { lte: now } }] },
        { OR: [{ validTo: null }, { validTo: { gte: now } }] },
        { OR: [{ ticketsVacant: null }, { ticketsVacant: { gt: 0 } }] },
        { OR: [
          { validityMode: { not: 'VALID_DAYS_AFTER_PURCHASE' } },
          { validDaysAfterPurchase: { gt: 0 } },
        ] },
        { offers: { some: { active: true, priceRub: { gte: 100 } } } },
        {
          OR: terms.flatMap((term) => [
            { title: { contains: term, mode: 'insensitive' as const } },
            { shortTitle: { contains: term, mode: 'insensitive' as const } },
            { venue: { title: { contains: term, mode: 'insensitive' as const } } },
            { city: { title: { contains: term, mode: 'insensitive' as const } } },
          ]),
        },
        ...(cityFilter && cityFilter !== 'all'
          ? [{
              OR: [
                { city: { slug: { equals: cityFilter, mode: 'insensitive' as const } } },
                { city: { title: { equals: cityFilter, mode: 'insensitive' as const } } },
                { venue: { city: { slug: { equals: cityFilter, mode: 'insensitive' as const } } } },
                { venue: { city: { title: { equals: cityFilter, mode: 'insensitive' as const } } } },
              ],
            }]
          : []),
      ],
    },
    select: {
      id: true,
      slug: true,
      title: true,
      shortTitle: true,
      imageUrl: true,
      city: { select: { title: true } },
      venue: { select: { title: true, city: { select: { title: true } } } },
    },
    orderBy: [{ updatedAt: 'desc' }, { title: 'asc' }],
    take: limit,
  });
}

type PublicSearchAdmissionRow = Awaited<ReturnType<typeof searchAdmissions>>[number];

function mapPublicSearchAdmissionItem(product: PublicSearchAdmissionRow): PublicSearchItem {
  const city = product.city?.title || product.venue.city?.title || '';
  return {
    type: 'admission',
    label: product.shortTitle || product.title,
    sublabel: ['Билет', product.venue.title, city].filter(Boolean).join(' · '),
    href: `/admissions/${product.slug}`,
    imageUrl: product.imageUrl || null,
  };
}

/**
 * Align event search with `/events/[slug]` saleable gate (`hasUpcomingOrOpenSchedule`):
 * past / wide-lifetime-only rows must not deep-link to pages that return null → 404.
 */
async function searchEventsTrgm(
  term: string,
  like: string,
  cityFilter: string,
  limit: number,
): Promise<TrgmRow[]> {
  try {
    if (cityFilter && cityFilter !== 'all') {
      const cityLike = `%${cityFilter}%`;
      return await prisma.$queryRaw<TrgmRow[]>`
        select
          e.id,
          e.slug,
          e.title,
          e."imageUrl" as "imageUrl",
          c.title as city,
          v.title as venue,
          greatest(
            similarity(lower(e.title), ${term}),
            case when lower(e.title) like ${like} then 0.45 else 0 end
          )::float8 as score
        from "Event" e
        left join "City" c on c.id = e."primaryCityId"
        left join "Venue" v on v.id = e."venueId"
        where e.status not in ('HIDDEN', 'DRAFT')
          and exists (
            select 1
            from "EventSession" s
            where s."eventId" = e.id
              and (
                e.kind = 'OPEN_DATE'
                or lower(coalesce(s."sourceStatus", '')) in ('open_date', 'widget')
                or s."startsAt" >= now() - interval '15 minutes'
                or (
                  s."startsAt" < now()
                  and s."endsAt" is not null
                  and s."endsAt" >= now()
                  and s."endsAt" - s."startsAt" <= interval '36 hours'
                )
              )
          )
          and (
            lower(e.title) % ${term}
            or lower(e.title) like ${like}
          )
          and (
            lower(coalesce(c.title, '')) = ${cityFilter}
            or lower(coalesce(c.slug, '')) = ${cityFilter}
            or lower(coalesce(c.title, '')) like ${cityLike}
          )
        order by score desc, e.title asc
        limit ${limit}
      `;
    }

    return await prisma.$queryRaw<TrgmRow[]>`
      select
        e.id,
        e.slug,
        e.title,
        e."imageUrl" as "imageUrl",
        c.title as city,
        v.title as venue,
        greatest(
          similarity(lower(e.title), ${term}),
          case when lower(e.title) like ${like} then 0.45 else 0 end
        )::float8 as score
      from "Event" e
      left join "City" c on c.id = e."primaryCityId"
      left join "Venue" v on v.id = e."venueId"
      where e.status not in ('HIDDEN', 'DRAFT')
        and exists (
          select 1
          from "EventSession" s
          where s."eventId" = e.id
            and (
              e.kind = 'OPEN_DATE'
              or lower(coalesce(s."sourceStatus", '')) in ('open_date', 'widget')
              or s."startsAt" >= now() - interval '15 minutes'
              or (
                s."startsAt" < now()
                and s."endsAt" is not null
                and s."endsAt" >= now()
                and s."endsAt" - s."startsAt" <= interval '36 hours'
              )
            )
        )
        and (
          lower(e.title) % ${term}
          or lower(e.title) like ${like}
        )
      order by score desc, e.title asc
      limit ${limit}
    `;
  } catch {
    // Extension missing / index lag - ILIKE fallback.
    return searchEventsIlikeFallback(like, cityFilter, limit);
  }
}

async function searchEventsIlikeFallback(
  like: string,
  cityFilter: string,
  limit: number,
): Promise<TrgmRow[]> {
  const now = new Date();
  const grace = new Date(now.getTime() - 15 * 60 * 1000);
  const rows = await prisma.event.findMany({
    where: {
      status: { notIn: ['HIDDEN', 'DRAFT'] },
      title: { contains: like.replace(/%/g, ''), mode: 'insensitive' },
      OR: [
        { kind: 'OPEN_DATE' },
        {
          sessions: {
            some: {
              OR: [
                { sourceStatus: { equals: 'open_date', mode: 'insensitive' } },
                { sourceStatus: { equals: 'widget', mode: 'insensitive' } },
                { startsAt: { gte: grace } },
                {
                  AND: [
                    { startsAt: { lt: now } },
                    { endsAt: { gte: now } },
                  ],
                },
              ],
            },
          },
        },
      ],
      ...(cityFilter && cityFilter !== 'all'
        ? {
            primaryCity: {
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
      imageUrl: true,
      kind: true,
      primaryCity: { select: { title: true } },
      venue: { select: { title: true, editorialTitle: true } },
      sessions: {
        select: { startsAt: true, endsAt: true, sourceStatus: true },
        take: 8,
      },
    },
    take: Math.max(limit * 3, 12),
    orderBy: { title: 'asc' },
  });
  const saleable = rows.filter((row: {
    kind: string;
    sessions: Array<{ startsAt: Date | null; endsAt: Date | null; sourceStatus: string | null }>;
  }) => {
    if (String(row.kind).toUpperCase() === 'OPEN_DATE') return true;
    return row.sessions.some((session) => {
      const status = String(session.sourceStatus || '').toLowerCase();
      if (status === 'open_date' || status === 'widget') return true;
      const startsAt = session.startsAt ? session.startsAt.getTime() : NaN;
      const endsAt = session.endsAt ? session.endsAt.getTime() : NaN;
      if (Number.isFinite(startsAt) && startsAt >= grace.getTime()) return true;
      if (
        Number.isFinite(startsAt) &&
        Number.isFinite(endsAt) &&
        startsAt < now.getTime() &&
        endsAt >= now.getTime() &&
        endsAt - startsAt <= 36 * 60 * 60 * 1000
      ) {
        return true;
      }
      return false;
    });
  });
  return saleable.slice(0, limit).map((row: {
    id: string;
    slug: string;
    title: string;
    imageUrl: string | null;
    primaryCity: { title: string } | null;
    venue: { title: string; editorialTitle: string | null } | null;
  }) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    score: 0.4,
    city: row.primaryCity?.title ?? null,
    venue: row.venue?.editorialTitle || row.venue?.title || null,
    imageUrl: row.imageUrl,
  }));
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
