import type { PublicDestinationDto } from '@daibilet/contracts/public';
import { matchDestination } from '@/lib/selected-city';

export type PlacesCityResolution =
  | { kind: 'found'; city: PublicDestinationDto; destinations: PublicDestinationDto[] }
  | { kind: 'missing' }
  | { kind: 'unavailable'; cause: unknown };

function isPublicDestination(value: unknown): value is PublicDestinationDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const destination = value as Partial<PublicDestinationDto>;
  return (
    typeof destination.name === 'string' &&
    (destination.type === 'city' || destination.type === 'region') &&
    typeof destination.events === 'number' &&
    Number.isFinite(destination.events) &&
    typeof destination.venues === 'number' &&
    Number.isFinite(destination.venues) &&
    Array.isArray(destination.categories) &&
    destination.categories.every(
      (category) =>
        Boolean(category) &&
        typeof category.name === 'string' &&
        typeof category.events === 'number' &&
        Number.isFinite(category.events),
    )
  );
}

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

  if (
    !Array.isArray(payload?.destinations) ||
    !payload.destinations.every(isPublicDestination)
  ) {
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
