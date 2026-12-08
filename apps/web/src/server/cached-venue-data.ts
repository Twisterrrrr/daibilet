import { unstable_cache } from 'next/cache';

import '@/lib/env';
import type { PublicVenuePageDto } from '@daibilet/contracts/public';
import { PUBLIC_PAGE_REVALIDATE, VENUE_PAGE_CACHE_TAG } from '@/server/cache-config';
import {
  fetchPublicApiJson,
  resolvePublicApiBaseForPath,
  type SsrApiTrace,
} from '@/server/public-api-client';

import { venueReadFlight } from '@/server/public-read-flight';
import { parsePublicVenue } from '@/server/public-read-validation';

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
async function loadCachedPublicVenueDto(key: string, ssrTrace?: SsrApiTrace) {
  const path = `/api/public/venues/${encodeURIComponent(key)}`;
  const apiBase = resolvePublicApiBaseForPath(path);
  const cached = unstable_cache(
    () => venueReadFlight.run(JSON.stringify([apiBase, key]), async () => {
      const payload = await fetchPublicApiJson<PublicVenuePageDto | null>(
        path,
        {
          // Cold DTO work can exceed 8s; one bounded retry lets the completed backend build be reused.
          timeoutMs: 12_000,
          retries: 1,
          notFoundAsNull: true,
          parse: parsePublicVenue,
          ssrTrace,
        },
      );
      if (payload === null) throw new VenueDtoMissError(key);
      return payload;
    }),
    ['public-venue-dto-v10-validated', apiBase, key],
    venueCacheOptions,
  );

  try {
    return await cached();
  } catch (error) {
    // True miss → null → HTTP 404. Next often wraps the throw; match by message too.
    const msg = error instanceof Error ? error.message : String(error);
    if (error instanceof VenueDtoMissError || msg.includes('venue_dto_miss:')) return null;
    // Timeouts / 5xx / connect errors: propagate to ISR without saving a successful placeholder response.
    if (ssrTrace) {
      console.warn(JSON.stringify({
        event: 'ssr_data_cache_refresh_failed',
        requestId: ssrTrace.requestId,
        route: ssrTrace.route,
        endpoint: '/api/public/venues/:slug',
        errorType: error instanceof Error ? error.name : 'unknown',
      }));
    } else {
      console.warn(`[venue-dto-cache] unavailable after cache error: ${error instanceof Error ? error.name : 'unknown'}`);
    }
    throw error instanceof Error ? error : new Error(msg);
  }
}

export async function getCachedPublicVenueDto(slug: string, ssrTrace?: SsrApiTrace) {
  const key = normalizeVenueSlug(slug);
  if (!key) return null;

  return loadCachedPublicVenueDto(key, ssrTrace);
}
