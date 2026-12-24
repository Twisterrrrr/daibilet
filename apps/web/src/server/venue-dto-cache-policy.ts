// Policy for the cached venue DTO served by /venues/[slug] and /locations/[slug].
//
// unstable_cache keeps returning the last cached value when a stale refresh
// throws. The venue DTO throws on a 404 miss so misses are not cached, which
// means a venue hidden after its last successful render can keep yielding a
// positive DTO (and 200 HTML) far beyond revalidate. Once the payload is older
// than this bound we re-verify it through a short-lived probe that stores a
// miss instead of throwing.

/** Positive DTO older than this must be re-verified with the backend. */
export const VENUE_DTO_MAX_STALE_MS = 10 * 60 * 1000;

/** Short TTL of the freshness probe (caches a miss for at most this long). */
export const VENUE_DTO_RECHECK_REVALIDATE_SECONDS = 60;

export function venueDtoGeneratedAtMs(
  payload: { generatedAt?: string | null } | null | undefined,
): number | null {
  const value = String(payload?.generatedAt || '').trim();
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function needsVenueDtoRecheck(
  payload: { generatedAt?: string | null } | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const generatedAt = venueDtoGeneratedAtMs(payload);
  if (generatedAt == null) return false;
  return nowMs - generatedAt > VENUE_DTO_MAX_STALE_MS;
}
