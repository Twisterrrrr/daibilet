import { isExcludedHpVenuePublicSlug } from '@daibilet/backend/excluded-provider-scope';

const VENUE_ROUTE_PREFIXES = ['/venues/', '/locations/'] as const;

function normalizePathname(pathname: string): string {
  const trimmed = String(pathname || '').trim().toLowerCase();
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, '') : trimmed;
}

/**
 * Public venue/location URL of the terminated TicketsCloud supplier museum.
 *
 * Exact slugs only: Novosibirsk "Хогвартс Холл" keeps the
 * `muzei-garri-pottera-hogvarts-holl-*` slug and must stay public, so a prefix
 * or substring match here would hide the wrong venue.
 */
export function isExcludedProviderVenuePath(pathname: string): boolean {
  const normalized = normalizePathname(pathname);
  for (const prefix of VENUE_ROUTE_PREFIXES) {
    if (!normalized.startsWith(prefix)) continue;
    const slug = normalized.slice(prefix.length);
    if (!slug || slug.includes('/')) return false;
    return isExcludedHpVenuePublicSlug(slug);
  }
  return false;
}
