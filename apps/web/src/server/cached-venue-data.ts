import { unstable_cache } from 'next/cache';

import '@/lib/env';
import type { PublicVenuePageDto } from '@daibilet/contracts/public';
import { PUBLIC_PAGE_REVALIDATE, VENUE_PAGE_CACHE_TAG, venuePageCacheTag } from '@/server/cache-config';
import { fetchPublicApiJson } from '@/server/public-api-client';
import {
  VENUE_DTO_RECHECK_REVALIDATE_SECONDS,
  needsVenueDtoRecheck,
} from '@/server/venue-dto-cache-policy';

export { VENUE_PAGE_CACHE_TAG };

const venueCacheOptions = {
  revalidate: PUBLIC_PAGE_REVALIDATE,
  tags: [VENUE_PAGE_CACHE_TAG] as string[],
};

function normalizeVenueSlug(slug: string): string {
  try {
    return decodeURIComponent(String(slug || '').trim()).toLowerCase();
  } catch {
    return String(slug || '').trim().toLowerCase();
  }
}

class VenueDtoMissError extends Error {
  constructor(slug: string) {
    super(`venue_dto_miss:${slug}`);
    this.name = 'VenueDtoMissError';
  }
}

/**
 * Bounded freshness re-check for a positive DTO that is older than its TTL.
 *
 * unstable_cache returns the last cached value when a stale refresh throws
 * (Next 16 unstable-cache.js catch -> cachedResponse). The main cache throws on
 * a 404 so a miss is never cached, which lets a hidden venue keep producing a
 * positive DTO and 200 HTML indefinitely. The probe stores a miss (null) for a
 * short TTL instead of throwing; a transient backend failure keeps the stale
 * payload so an outage never turns a live venue into a 404.
 */
async function recheckStaleVenueDto(
  key: string,
  stale: PublicVenuePageDto,
  tags: string[],
): Promise<PublicVenuePageDto | null> {
  const probe = unstable_cache(
    async () => {
      const fresh = await fetchPublicApiJson<PublicVenuePageDto | null>(
        `/api/public/venues/${encodeURIComponent(key)}`,
        {
          timeoutMs: 12_000,
          retries: 1,
          notFoundAsNull: true,
          revalidateSeconds: VENUE_DTO_RECHECK_REVALIDATE_SECONDS,
        },
      );
      return fresh?.venue ? fresh : null;
    },
    ['public-venue-dto-fresh-probe-v1', key],
    { revalidate: VENUE_DTO_RECHECK_REVALIDATE_SECONDS, tags },
  );
  try {
    return await probe();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.warn(`[venue-dto-cache] freshness probe failed for ${key}:`, msg);
    return stale;
  }
}

/**
 * Shared cached venue DTO for generateMetadata + page (avoids double cold build).
 * Next Data Cache is required for ISR HIT on `/venues/[slug]` (Prisma alone stays dynamic/no-store).
 *
 * Soft-misses (API 404 / empty) must NOT be cached: a cached `null` poisons HTML as persistent
 * Next 404 (x-nextjs-cache=STALE) even after the venue becomes available. Throw inside the
 * cache fn so Next does not store the miss; re-fetch on the next request.
 *
 * Transient API/network failures must NOT become `null` either: ISR preserves previous successful HTML on
 * revalidation failure. Treating downtime as miss → `notFound()` → year-long STALE HTML 404
 * for live URLs (e.g. /locations/saint-petersburg-vladimirskiy-sobor while API still had the row).
 */
export async function getCachedPublicVenueDto(slug: string) {
  const key = normalizeVenueSlug(slug);
  if (!key) return null;
  const cacheTags = [VENUE_PAGE_CACHE_TAG, venuePageCacheTag(key)];

  const cached = unstable_cache(
    async () => {
      const payload = await fetchPublicApiJson<PublicVenuePageDto | null>(
        `/api/public/venues/${encodeURIComponent(key)}`,
        {
          // Cold DTO work can exceed 8s; one bounded retry lets the completed backend build be reused.
          timeoutMs: 12_000,
          retries: 1,
          notFoundAsNull: true,
          revalidateSeconds: PUBLIC_PAGE_REVALIDATE,
        },
      );
      if (!payload?.venue) throw new VenueDtoMissError(key);
      return payload;
    },
    ['public-venue-dto-v8-transient-retry', key],
    { ...venueCacheOptions, tags: cacheTags },
  );

  let payload: PublicVenuePageDto | null;
  try {
    payload = await cached();
  } catch (error) {
    // True miss → null → HTTP 404. Next often wraps the throw; match by message too.
    const msg = error instanceof Error ? error.message : String(error);
    if (error instanceof VenueDtoMissError || msg.includes('venue_dto_miss:')) return null;
    // Timeouts / 5xx / connect errors: propagate to ISR without saving a successful placeholder response.
    console.warn(`[venue-dto-cache] unavailable after cache error for ${key}:`, msg);
    throw error instanceof Error ? error : new Error(msg);
  }

  if (!payload?.venue || !needsVenueDtoRecheck(payload)) return payload;
  return await recheckStaleVenueDto(key, payload, cacheTags);
}
