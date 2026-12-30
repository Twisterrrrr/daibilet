import { unstable_cache } from 'next/cache';
import { memoizeSuccessfulPublicRead } from '@/server/public-read-request-memo';
import { cache } from 'react';

import '@/lib/env';
import type {
  PublicCatalogDto,
  PublicDestinationDto,
  PublicLandingDto,
} from '@daibilet/contracts/public';
import { HOME_PAGE_CACHE_TAG, PUBLIC_PAGE_REVALIDATE } from '@/server/cache-config';
import { resolveCoverContentFingerprints } from '@/server/cover-image-fingerprint';
import { fetchPublicApiJson } from '@/server/public-api-client';
import { matchDestination } from '@/lib/selected-city';
import { isLandingInSelection } from '@/lib/landing-features';
import { orderLandingCatalogItems } from '@/lib/landing-catalog-order';

export { HOME_PAGE_CACHE_TAG };

const homeCacheOptions = {
  revalidate: PUBLIC_PAGE_REVALIDATE,
  tags: [HOME_PAGE_CACHE_TAG] as string[],
};

type HomePageData = {
  destinationsPayload: { generatedAt?: string; destinations: PublicDestinationDto[] };
  catalogPayload: PublicCatalogDto;
  landingsCatalog: { generatedAt?: string; city?: string; items: PublicLandingDto[] };
};

type HomeArticlesPayload = { articles?: unknown } | null;

function emptyHomePageData(): HomePageData {
  const generatedAt = new Date().toISOString();
  return {
    destinationsPayload: { generatedAt, destinations: [] },
    catalogPayload: {
      generatedAt,
      items: [],
      total: 0,
      limit: 50,
      offset: 0,
      hasMore: false,
      facets: {
        cities: [],
        categories: [],
        subcategories: [],
        landings: [],
        priceSteps: [],
      },
    },
    landingsCatalog: { generatedAt, city: 'all', items: [] },
  };
}

export const getHomeDestinations = memoizeSuccessfulPublicRead(unstable_cache(
  () => fetchPublicApiJson<HomePageData['destinationsPayload']>('/api/public/destinations', { timeoutMs: 3_000 }),
  ['home-destinations-v4-http'],
  homeCacheOptions,
));

function homeCatalogSearchParams(citySlug?: string | null) {
  const city = String(citySlug || '').trim();
  // 40 is enough for editors + now-tabs + popular after cover dedupe; sections are
  // built on the server so the client island no longer carries the full pool.
  return city
    ? { limit: 40, sort: 'popular' as const, city }
    : { limit: 40, sort: 'popular' as const };
}

export const getHomeCatalog = cache(unstable_cache(
  () =>
    fetchPublicApiJson<PublicCatalogDto>('/api/public/events', {
      searchParams: homeCatalogSearchParams(),
      timeoutMs: 5_000,
    }),
  ['home-catalog-v10-http'],
  homeCacheOptions,
));

export async function getHomeCatalogForCity(citySlug?: string | null): Promise<PublicCatalogDto> {
  const city = String(citySlug || '').trim();
  if (!city) return getHomeCatalog();
  const cached = unstable_cache(
    () =>
      fetchPublicApiJson<PublicCatalogDto>('/api/public/events', {
        searchParams: homeCatalogSearchParams(city),
        timeoutMs: 5_000,
      }),
    ['home-catalog-v10-http', city],
    homeCacheOptions,
  );
  return cached();
}

/**
 * S3 HEAD ETag fingerprints for home rails dedupe.
 * Kept off the per-request path: same 300s tag/revalidate as catalog.
 * Returns a plain object (JSON-serializable for unstable_cache).
 */
export const getHomeCoverFingerprints = unstable_cache(
  async (): Promise<Record<string, string>> => {
    try {
      const catalog = await getHomeCatalog();
      const map = await resolveCoverContentFingerprints(
        (catalog.items ?? []).map((item) => item.imageUrl),
        { concurrency: 4, budgetMs: 650 },
      );
      return Object.fromEntries(map);
    } catch (error) {
      console.warn('[home-cover-fingerprints] unavailable during SSG, skipping:', error);
      return {};
    }
  },
  ['home-cover-fingerprints-v1'],
  homeCacheOptions,
);

export const getHomeLandings = unstable_cache(
  async () => {
    const payload = await fetchPublicApiJson<HomePageData['landingsCatalog']>('/api/public/landings-catalog', {
      timeoutMs: 4_000,
    });
    return {
      ...payload,
      items: orderLandingCatalogItems(
        (payload.items || []).filter((item) => isLandingInSelection(item.slug)),
      ),
    };
  },
  ['home-landings-v3-http'],
  homeCacheOptions,
);

/**
 * Blog promo strip on home. Must stay inside unstable_cache: a raw
 * fetchPublicApiJson (cache: 'no-store') in the RSC tree forces the whole `/`
 * route to private/no-store and disables nginx ISR HIT for Yandex/crawlers.
 */
export const getHomeArticles = unstable_cache(
  async () => {
    try {
      // Home UI only renders 4 cards - avoid a 20-article JSON blob in Data Cache/RSC.
      return await fetchPublicApiJson<Exclude<HomeArticlesPayload, null>>('/api/public/articles', {
        searchParams: { limit: 8 },
        timeoutMs: 1_200,
      });
    } catch {
      return null;
    }
  },
  ['home-articles-v3-http'],
  homeCacheOptions,
);

/** Partial failure must not wipe the whole home — use allSettled + empty fallbacks. */
export async function getHomePageData(cityHint?: string | null): Promise<HomePageData> {
  const empty = emptyHomePageData();
  // The unfiltered national homepage does not need to wait for destination lookup.
  const destinationsPromise=getHomeDestinations();
  const catalogPromise=String(cityHint||'').trim()&&cityHint!=='all'
    ? destinationsPromise.catch(()=>empty.destinationsPayload).then(destinations=>{
      const matched=matchDestination(destinations.destinations,cityHint);
      return getHomeCatalogForCity(matched?.slug||matched?.sourceSlug||null);
    })
    : getHomeCatalog();
  const [destinationsResult,catalogResult,landingsResult]=await Promise.allSettled([
    destinationsPromise,catalogPromise,getHomeLandings(),
  ]);
  const destinationsPayload=destinationsResult.status==='fulfilled'?destinationsResult.value:empty.destinationsPayload;

  return {
    destinationsPayload,
    catalogPayload: catalogResult.status === 'fulfilled' ? catalogResult.value : empty.catalogPayload,
    landingsCatalog: landingsResult.status === 'fulfilled' ? landingsResult.value : empty.landingsCatalog,
  };
}
