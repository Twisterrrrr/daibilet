/** Pure, immutable city x Places type projection of an independently admitted cut.
 * Uses the reviewed route/filter map. No title inference, publication or redirects. */
import type { PublicVenueDto, PublicVenuesDto } from './types/public.js';
import { deriveStats, validatePlacesListExtension, valueHash } from './places-list-admission.mjs';
import { publicVenueRowMatchesCatalogFilter } from './legacy-facet-helpers.mjs';

import { placeRouteFilters } from '@daibilet/contracts/place-route-filters';
export { placeRouteFilters };
export type PlacePhysicalSlice = {
  generatedAt: string;
  total: number;
  countsPending: false;
  stats: NonNullable<PublicVenuesDto['stats']> & { subtypes: Record<string,number>; catalogCategories: Record<string,number>; events: number; venuesWithEvents: number };
  cards: Array<{ row: PublicVenueDto }>;
};
type AdmittedPlaces = { cities: Record<string, PlacePhysicalSlice> };
export type PlacesPhysicalIndex = { sourcePlacesSha256: string; scopes: Record<string, Record<string, string>> };

export function writePlacesPhysicalScopes(
  places: unknown, builtAt: number,
  write: (city: string, type: string, value: PlacePhysicalSlice) => string,
): PlacesPhysicalIndex {
  if (!validatePlacesListExtension(places, builtAt)) throw new Error('Invalid admitted Places slice');
  const admitted = places as AdmittedPlaces;
  const scopes: PlacesPhysicalIndex['scopes'] = Object.create(null);
  for (const [city, slice] of Object.entries(admitted.cities)) {
    const rows = slice.cards.map(card => card.row);
    const files: Record<string, string> = Object.create(null);
    files.all = write(city, 'all', slice);
    for (const [type, [typeFilter, subtypeFilter]] of Object.entries(placeRouteFilters)) {
      const selected = rows.filter(row => publicVenueRowMatchesCatalogFilter(row, typeFilter, subtypeFilter));
      const stats = deriveStats(selected, selected.map(row => row.city));
      // Legacy facets: city and type chips are measured before the type filter;
      // scale/logistics and event totals are measured on the filtered subset.
      const typed = {
        generatedAt: slice.generatedAt, total: selected.length, countsPending: false as const,
        stats: { ...stats, cities: slice.stats.cities, types: slice.stats.types,
          subtypes: slice.stats.subtypes, catalogCategories: slice.stats.catalogCategories },
        cards: selected.map(row => ({ row })),
      };
      files[type] = write(city, type, typed);
    }
    scopes[city] = files;
  }
  return { sourcePlacesSha256: valueHash(places), scopes };
}
