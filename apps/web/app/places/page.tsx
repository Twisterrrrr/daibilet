import type { Metadata } from 'next';
import { unstable_noStore as noStore } from 'next/cache';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { Suspense } from 'react';

import { PlacesHubView } from '@/components/PlacesHubView.client';
import { PlacesHubSsrFallback } from '@/components/PlacesHubSsrFallback';
import { SiteLayout } from '@/components/SiteLayout';
import { cityToNominative } from '@/lib/city-declension';
import {
  buildPlacesListingSeo,
  firstPlacesQueryValue,
  normalizePlacesFamily,
} from '@/lib/places-seo';
import { decodeSelectedCityCookie, isAllCitiesQuery, matchDestination, SELECTED_CITY_COOKIE } from '@/lib/selected-city';
import {
  INDEX_FOLLOW_ROBOTS,
  NOINDEX_FOLLOW_ROBOTS,
  buildShareMetadata,
  canonicalHref,
  pageTitle,
} from '@/lib/seo-meta';

import { withSoftTimeout } from '@/lib/soft-timeout';
import { normalizeVenueKind, resolvePlacesHubCategoryChip } from '@/lib/venue-meta';
import {
  isConfirmedEmptyVenueCatalogPayload,
  parseVenueCatalogPageParam,
  mapVenueCatalogFeedPage,
  venueCatalogCacheKey,
  venueCatalogDefaultQueryKey,
  VENUE_CATALOG_PAGE_SIZE,
  type VenueCatalogSort,
  type VenueCatalogFeedQuery,
} from '@/lib/venue-catalog-feed';
import {
  getCachedDestinations,
  getCachedVenuesCatalog,
} from '@/server/cached-public-surfaces';

export const revalidate = 300;

type PageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const EMPTY_FEED = mapVenueCatalogFeedPage({
  generatedAt: new Date(0).toISOString(),
  total: 0,
  venues: [],
  page: 1,
  nextCursor: null,
  hasMore: false,
  limit: VENUE_CATALOG_PAGE_SIZE,
});

const VENUE_LIST_TIMEOUT_MS = 6000;
const VENUE_LIST_RETRY_TIMEOUT_MS = 2500;

export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  const params = await searchParams;
  const cityRaw = firstPlacesQueryValue(params.city);
  let cityName: string | null = null;
  let citySlug: string | null = null;
  if (cityRaw && !isAllCitiesQuery(cityRaw)) {
    citySlug = cityRaw;
    try {
      const payload = await getCachedDestinations();
      const destinations = payload?.destinations || [];
      const matched = matchDestination(destinations, cityRaw);
      cityName = matched?.name || (/[а-яё]/i.test(cityRaw) ? cityRaw : null);
      if (!cityName) {
        const fromSlug = cityToNominative(cityRaw);
        if (/[а-яё]/i.test(fromSlug)) cityName = fromSlug;
      }
      citySlug = matched?.slug || citySlug;
    } catch {
      cityName = /[а-яё]/i.test(cityRaw) ? cityRaw : null;
      if (!cityName) {
        const fromSlug = cityToNominative(cityRaw);
        if (/[а-яё]/i.test(fromSlug)) cityName = fromSlug;
      }
    }
  }

  const seo = buildPlacesListingSeo({
    cityName,
    citySlug,
    q: firstPlacesQueryValue(params.q),
    type: firstPlacesQueryValue(params.type),
    family: firstPlacesQueryValue(params.family),
    page: firstPlacesQueryValue(params.page),
    hasEvents: firstPlacesQueryValue(params.hasEvents),
    sort: firstPlacesQueryValue(params.sort),
    category: firstPlacesQueryValue(params.category),
  });
  const cleanTitle = pageTitle(seo.title);
  const canonical = canonicalHref(seo.canonicalPath);
  return {
    title: cleanTitle,
    description: seo.description,
    alternates: { canonical },
    robots: seo.indexable ? INDEX_FOLLOW_ROBOTS : NOINDEX_FOLLOW_ROBOTS,
    ...buildShareMetadata({
      title: `${cleanTitle} | Дайбилет`,
      description: seo.description,
      path: seo.canonicalPath,
    }),
  };
}

/**
 * Unified Places catalog. Entity URLs stay `/venues/[slug]` and `/locations/[slug]`.
 * SSR must follow `?family=` so `/locations` → `/places?family=location` is not a venues first paint.
 */
export default async function PlacesIndexPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const family = normalizePlacesFamily(firstPlacesQueryValue(params.family)) || 'all';
  const cityRaw = firstPlacesQueryValue(params.city);
  const city = cityRaw && !isAllCitiesQuery(cityRaw) ? cityRaw : '';
  if (process.env.DAIBILET_PLACES_CITY_ONLY === '1') {
    const preferred = cityRaw
      ? city || null
      : decodeSelectedCityCookie((await cookies()).get(SELECTED_CITY_COOKIE)?.value);
    const directory = preferred
      ? await withSoftTimeout(getCachedDestinations(), 900, null, 'places-city-directory')
      : null;
    const destination = preferred ? matchDestination(directory?.destinations || [], preferred) : null;
    if (!destination?.slug || destination.type !== 'city') {
      return <SiteLayout><section className="container-page py-8" data-places-choose-city>
        <h1 className="font-display text-3xl font-bold">{'\u041c\u0435\u0441\u0442\u0430'}</h1>
        <p>{'\u0412\u044b\u0431\u0435\u0440\u0438\u0442\u0435 \u0433\u043e\u0440\u043e\u0434, \u0447\u0442\u043e\u0431\u044b \u043f\u043e\u0441\u043c\u043e\u0442\u0440\u0435\u0442\u044c \u043c\u0435\u0441\u0442\u0430.'}</p>
        <Link href="/cities" prefetch={false}>{'\u0413\u043e\u0440\u043e\u0434\u0430'}</Link>
      </section></SiteLayout>;
    }
    const token = destination.slug;
    const page = parseVenueCatalogPageParam(firstPlacesQueryValue(params.page));
    const q = firstPlacesQueryValue(params.q)?.trim();
    const rawType = firstPlacesQueryValue(params.type)?.trim();
    const chip = resolvePlacesHubCategoryChip(rawType);
    const type = chip ? chip.types.join(',') || undefined : rawType ? normalizeVenueKind(rawType) : undefined;
    const subtype = chip?.subtypes?.join(',') || undefined;
    const hasEvents = ['1', 'true', 'yes'].includes(firstPlacesQueryValue(params.hasEvents)?.trim().toLowerCase() || '');
    const rawSort = firstPlacesQueryValue(params.sort).trim().toLowerCase();
    const sort: VenueCatalogSort = rawSort === 'asc' || rawSort === 'desc' || rawSort === 'mixed' ? rawSort : 'events';
    const query = { family: family as 'all' | 'institution' | 'location', city: token, geoScope: 'city' as const, page, q, type, subtype, hasEvents, sort, limit: VENUE_CATALOG_PAGE_SIZE } satisfies VenueCatalogFeedQuery;
    const payload = await withSoftTimeout(getCachedVenuesCatalog(family, query), VENUE_LIST_TIMEOUT_MS, null, 'places-city-scope');
    const initialPage = payload ? mapVenueCatalogFeedPage(payload) : EMPTY_FEED;
    const initialQueryKey = venueCatalogCacheKey(query);
    const confirmedEmpty = Boolean(payload && isConfirmedEmptyVenueCatalogPayload(payload));
    if (!payload) noStore();
    return <SiteLayout>
      <Suspense fallback={<PlacesHubSsrFallback page={initialPage} family={family} cityName={destination.name} citySlug={token} />}>
        <PlacesHubView initialPage={initialPage} initialQueryKey={initialQueryKey}
          confirmedEmpty={confirmedEmpty} key={token} fixedCity={{ token, name: destination.name }} />
      </Suspense>
    </SiteLayout>;
  }
  let initialPage = EMPTY_FEED;
  let confirmedEmpty = false;
  try {
    const emptyPayload = {
      generatedAt: new Date(0).toISOString(),
      total: 0,
      venues: [] as never[],
      page: 1,
      nextCursor: null,
      hasMore: false,
      limit: VENUE_CATALOG_PAGE_SIZE,
    };
    const catalogOpts = {
      limit: VENUE_CATALOG_PAGE_SIZE,
      counts: false as const,
      ...(city ? { city } : {}),
    };
    const payload = await withSoftTimeout(
      getCachedVenuesCatalog(family, catalogOpts),
      VENUE_LIST_TIMEOUT_MS,
      emptyPayload,
      'places-list',
    );
    initialPage = mapVenueCatalogFeedPage(payload);
    confirmedEmpty = Boolean(city && isConfirmedEmptyVenueCatalogPayload(payload));
    if (!initialPage.venues.length && !confirmedEmpty) {
      const retry = await withSoftTimeout(
        getCachedVenuesCatalog(family, catalogOpts),
        VENUE_LIST_RETRY_TIMEOUT_MS,
        emptyPayload,
        'places-list-retry',
      );
      initialPage = mapVenueCatalogFeedPage(retry);
      confirmedEmpty = Boolean(city && isConfirmedEmptyVenueCatalogPayload(retry));
    }
    if (!initialPage.venues.length) noStore();
  } catch {
    noStore();
    initialPage = EMPTY_FEED;
  }

  const initialQueryKey = city
    ? venueCatalogCacheKey({
        family,
        city,
        sort: 'events',
        page: 1,
        limit: VENUE_CATALOG_PAGE_SIZE,
      })
    : venueCatalogDefaultQueryKey(family);

  return (
    <SiteLayout>
      <Suspense fallback={<PlacesHubSsrFallback page={initialPage} family={family || 'all'} />}>
        <PlacesHubView initialPage={initialPage} initialQueryKey={initialQueryKey} confirmedEmpty={confirmedEmpty} />
      </Suspense>
    </SiteLayout>
  );
}
