import { resolveCatalogCityApiSlugFromDto } from '@/lib/catalog-city-slug';
import { cityLookupSlug } from '@/lib/routes';
import { loadCityDto, type CityDtoLoad } from '@/server/cached-city-data';

/**
 * Resolve the city key that `/api/public/events?city=` actually filters by.
 *
 * `moscow` / `saint-petersburg` / `nizhny-novgorod` are public URL slugs; the
 * catalog only matches stored slugs (`moskva`, `sankt-peterburg`,
 * `nizhniy-novgorod`). Reuses the reviewed alias table plus the cached city DTO
 * instead of introducing another dictionary.
 */
export async function resolveCatalogCityApiSlug(
  publicCitySlug: string,
  options: { loadCity?: (slug: string) => Promise<CityDtoLoad> } = {},
): Promise<string> {
  const lookup = cityLookupSlug(publicCitySlug);
  const loadCity = options.loadCity || loadCityDto;
  try {
    const loaded = await loadCity(lookup);
    if (loaded.kind === 'ok') {
      return resolveCatalogCityApiSlugFromDto(publicCitySlug, loaded.payload.city?.slug);
    }
  } catch (error) {
    console.warn(`[catalog-city-slug] loadCity failed for ${lookup}:`, error);
  }
  return lookup;
}
