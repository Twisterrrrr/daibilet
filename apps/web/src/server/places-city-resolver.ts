import type { PublicDestinationDto } from '@daibilet/contracts/public';
import { matchDestination } from '@/lib/selected-city';

export type PlacesCityResolution =
  | { kind: 'found'; city: PublicDestinationDto; destinations: PublicDestinationDto[] }
  | { kind: 'missing' }
  | { kind: 'unavailable'; cause: unknown };

/** Keep a failed city-list read distinct from an authoritative missing-city result. */
export async function resolvePlacesCity(
  rawSlug: string,
  readDestinations: () => Promise<{ destinations?: PublicDestinationDto[] | null }>,
): Promise<PlacesCityResolution> {
  let payload: { destinations?: PublicDestinationDto[] | null };
  try {
    payload = await readDestinations();
  } catch (cause) {
    return { kind: 'unavailable', cause };
  }

  if (!Array.isArray(payload?.destinations)) {
    return { kind: 'unavailable', cause: new Error('invalid_destinations_payload') };
  }

  let citySlug = rawSlug;
  try {
    citySlug = decodeURIComponent(rawSlug);
  } catch {
    return { kind: 'missing' };
  }

  const city = matchDestination(payload.destinations, citySlug);
  return city?.type === 'city'
    ? { kind: 'found', city, destinations: payload.destinations }
    : { kind: 'missing' };
}

export class SsrDataUnavailableError extends Error {
  constructor(route: 'places-city' | 'venue-detail', requestId: string) {
    super(`ssr_data_unavailable:${route}:${requestId}`);
    this.name = 'SsrDataUnavailableError';
  }
}
