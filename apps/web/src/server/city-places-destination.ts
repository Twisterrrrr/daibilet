import { cityLookupSlug } from '@/lib/routes';
import { matchDestination } from '@/lib/selected-city';
import { getCachedDestinations } from '@/server/cached-public-surfaces';

export async function findCityPlacesDestination(segment: string) {
  const { destinations } = await getCachedDestinations();
  const cities = destinations.filter((destination) => destination.type === 'city');
  return matchDestination(cities, segment) ?? matchDestination(cities, cityLookupSlug(segment));
}
