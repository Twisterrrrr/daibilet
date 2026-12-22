import { cityLookupSlug } from '@/lib/routes';

/**
 * Public listing URLs use SEO path slugs (`moscow`, `saint-petersburg`,
 * `nizhny-novgorod`), while `/api/public/events?city=` matches the stored
 * destination slug (`moskva`, `sankt-peterburg`, `nizhniy-novgorod`). Passing
 * the URL slug straight to the catalog returns zero rows: audit 2026-12-22
 * found eleven indexable `/podborki/{intent}/{city}` pages stuck at
 * "0 событий" for that reason alone.
 *
 * The reviewed alias table (`cityLookupSlug`) is the first hop; the city DTO
 * slug is the source of truth for every other spelling (mirrors
 * `app/[segment]/events/page.tsx`, which resolves it from the same DTO).
 */
export function resolveCatalogCityApiSlugFromDto(
  publicCitySlug: string,
  cityDtoSlug?: string | null,
): string {
  const fromDto = String(cityDtoSlug || '').trim();
  if (fromDto) return fromDto;
  return cityLookupSlug(publicCitySlug);
}
