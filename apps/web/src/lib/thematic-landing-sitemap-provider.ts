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
      // QA 2026-12-22: an unavailable family must fail the chunk closed, not
      // return an empty candidate list that silently removes its URLs.
      if (!resolved) throw new Error(`thematic landing data unavailable for ${landingSlug}`);

      const candidates = new Map<string | null, LandingSitemapCandidate>();
      candidates.set(null, { citySlug: null, offers: resolved.data.total });

      const geoSlugs = new Set<string>();
      for (const facet of resolved.allData.facets.cities) {
        if (!facet.name || facet.name === 'Вся Россия' || facet.count <= 0 || facet.filterable === false) continue;
        const slug = geoSlug(facet.name);
        if (slug) geoSlugs.add(slug);
      }
      for (const facet of resolved.allData.facets.regions) {
        if (!facet.name || facet.count <= 0) continue;
        const slug = geoSlug(facet.name);
        if (slug) geoSlugs.add(slug);
      }

      for (const slug of geoSlugs) {
        if (candidates.has(slug)) continue;
        // Resolve each geo candidate through the same loader the route metadata
        // uses (scoped `data.total`). A facet count from the national snapshot
        // is not the number the page decides its robots on.
        const scoped = await loadThematicLandingData(landingSlug, slug, { nationalData: resolved.allData });
        if (!scoped) {
          throw new Error(`thematic landing geo unresolved for ${landingSlug}/${slug}`);
        }
        candidates.set(slug, {
          citySlug: slug,
          offers: scoped.data.total,
          hasEditorialSeoText: hasSeoListingEditorial(landingSlug, slug),
        });
      }

      return [...candidates.values()];
    },
  };
}

export const concertsLandingSitemapProvider = createThematicLandingSitemapProvider('concerts-genre');
export const familyLandingSitemapProvider = createThematicLandingSitemapProvider('family-kids');
