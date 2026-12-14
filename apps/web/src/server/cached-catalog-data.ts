import { unstable_cache } from 'next/cache';

import '@/lib/env';
import type { PublicCatalogDto } from '@daibilet/contracts/public';
import type { PublicCatalogQuery } from '@daibilet/contracts/schemas';
import { CATALOG_PAGE_SIZE_DEFAULT, CATALOG_PAGE_SIZE_MAX } from '@daibilet/contracts/catalog';
import { CATALOG_PAGE_CACHE_TAG, PUBLIC_PAGE_REVALIDATE } from '@/server/cache-config';
import { catalogQueryCacheKey } from '@/server/catalog-query';
import { fetchPublicApiJson } from '@/server/public-api-client';

export { CATALOG_PAGE_CACHE_TAG };

function catalogFetchTimeoutMs(query: PublicCatalogQuery): number {
  const limit =
    typeof query.limit === 'number' && Number.isFinite(query.limit)
      ? query.limit
      : CATALOG_PAGE_SIZE_DEFAULT;
  if (limit >= CATALOG_PAGE_SIZE_MAX) return 30_000;
  if (limit >= 100) return 20_000;
  return 8_000;
}

const catalogCacheOptions = {
  revalidate: PUBLIC_PAGE_REVALIDATE,
  tags: [CATALOG_PAGE_CACHE_TAG] as string[],
};

export async function getCachedCatalog(query: PublicCatalogQuery): Promise<PublicCatalogDto> {
  const key = catalogQueryCacheKey(query);
  const cached = unstable_cache(() => fetchPublicApiJson<PublicCatalogDto>('/api/public/events', {
    searchParams: query as Record<string, string | number | boolean | null | undefined>,
    timeoutMs: catalogFetchTimeoutMs(query),
  }), ['catalog-page-v3-http', key], {
    ...catalogCacheOptions,
    tags: [...catalogCacheOptions.tags, `catalog-query-${key}`],
  });
  return cached();
}

/**
 * Next can return a stale count and run its callback in the background. The
 * sitemap's sequential awaits don't serialize those callbacks: a single
 * render can still send the whole stale cohort to the API at once.
 * Gate the actual reads, without changing the cache or its error policy.
 */
export function createSitemapCountReadQueue() {
  let tail: Promise<void> = Promise.resolve();
  const pending = new Map<string, Promise<number>>();

  return function enqueue(key: string, read: () => Promise<number>): Promise<number> {
    const existing = pending.get(key);
    if (existing) return existing;

    const result = tail.then(read);
    pending.set(key, result);
    tail = result.then(() => undefined, () => undefined);
    void tail.then(() => { if (pending.get(key) === result) pending.delete(key); });
    return result;
  };
}

const enqueueSitemapCountRead = createSitemapCountReadQueue();

/** Cache only a validated count for the static sitemap; never admit a malformed 200. */
export async function getCachedCatalogTotalForSitemap(query: PublicCatalogQuery): Promise<number> {
  const key = catalogQueryCacheKey(query);
  return unstable_cache(() => enqueueSitemapCountRead(key, async () => {
    const { city, date, minPrice, maxPrice, sort } = query;
    const payload = await fetchPublicApiJson<{ total: number }>('/api/public/catalog/sitemap-count/v1', {
      searchParams: { city, date, minPrice, maxPrice, sort },
      timeoutMs: 8_000,
    });
    const total = payload?.total;
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) {
      throw new Error('Catalog returned an invalid total during static sitemap generation');
    }
    return total;
  }), ['catalog-page-v3-http-sitemap-count-v2', key], {
    ...catalogCacheOptions,
    tags: [...catalogCacheOptions.tags, `catalog-query-${key}`],
  })();
}
