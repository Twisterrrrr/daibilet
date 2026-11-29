import { hasSeoListingEditorial } from '@/data/seo-listing-texts';
import { loadThematicLandingData } from '../../app/new-year-ux-preview/thematic-landing-data';
import type { LandingSitemapCandidate, LandingSitemapProvider } from './landing-sitemap-v2';
import { citySlug } from './routes';
import { normalizeKnownCitySlug } from './landing-routes';

type ThematicLandingSlug = 'concerts-genre' | 'family-kids';

function geoSlug(name: string | null | undefined): string | null {
  if (!name || name === 'Вся Россия') return null;
  return normalizeKnownCitySlug(citySlug({ name }));
}

/** Build dynamic geography candidates from the exact facets shown on the landing. */
export function createThematicLandingSitemapProvider(
  landingSlug: ThematicLandingSlug,
): LandingSitemapProvider {
  return {
    landingSlug,
    async loadCandidates(): Promise<LandingSitemapCandidate[]> {
      const resolved = await loadThematicLandingData(landingSlug);
      if (!resolved) return [];

      const candidates = new Map<string | null, LandingSitemapCandidate>();
      candidates.set(null, { citySlug: null, offers: resolved.data.total });

      for (const facet of resolved.allData.facets.cities) {
        if (!facet.name || facet.name === 'Вся Россия' || facet.count <= 0 || facet.filterable === false) continue;
        const slug = geoSlug(facet.name);
        if (!slug) continue;
        candidates.set(slug, {
          citySlug: slug,
          offers: facet.count,
          hasEditorialSeoText: hasSeoListingEditorial(landingSlug, slug),
        });
      }

      for (const facet of resolved.allData.facets.regions) {
        if (!facet.name || facet.count <= 0) continue;
        const slug = geoSlug(facet.name);
        if (!slug || candidates.has(slug)) continue;
        candidates.set(slug, {
          citySlug: slug,
          offers: facet.count,
          hasEditorialSeoText: hasSeoListingEditorial(landingSlug, slug),
        });
      }

      return [...candidates.values()];
    },
  };
}

export const concertsLandingSitemapProvider = createThematicLandingSitemapProvider('concerts-genre');
export const familyLandingSitemapProvider = createThematicLandingSitemapProvider('family-kids');
