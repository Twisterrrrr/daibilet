import {
  cityPathSegment,
  isLandingCityAllowed,
  landingCategoryHref,
  MULTI_CITY_LANDING_SLUGS,
} from '@/lib/landing-routes';
import { isLandingRouteIndexable } from '@/lib/landing-indexability';

export type LandingSitemapCandidate = {
  citySlug?: string | null;
  offers: number;
  hasEditorialSeoText?: boolean;
};

export type LandingSitemapProvider = {
  landingSlug: string;
  loadCandidates: () => Promise<LandingSitemapCandidate[]>;
};

export type LandingSitemapV2Result = {
  paths: string[];
  /**
   * pathname -> indexable, recorded by the same `isLandingRouteIndexable`
   * resolver that the page metadata uses. `assertSitemapNoindexInvariant`
   * consumes this map so a `noindex` URL can never be emitted silently.
   */
  decisions: Map<string, boolean>;
};

/**
 * Internal v2 landing sitemap generator. Providers supply live geography and
 * offer counts; the shared landing policy decides indexability; existing route
 * helpers produce the canonical public paths.
 */
export async function buildLandingSitemapV2(
  providers: readonly LandingSitemapProvider[],
): Promise<LandingSitemapV2Result> {
  const paths = new Set<string>();
  const decisions = new Map<string, boolean>();

  for (const provider of providers) {
    const candidates = await provider.loadCandidates();
    for (const candidate of candidates) {
      const citySlug = candidate.citySlug || null;
      if (citySlug) {
        if (
          !MULTI_CITY_LANDING_SLUGS.has(provider.landingSlug) ||
          !isLandingCityAllowed(provider.landingSlug, citySlug) ||
          !cityPathSegment(citySlug)
        ) {
          continue;
        }
      }

      const path = landingCategoryHref(provider.landingSlug, citySlug);
      // Avoid silently falling back to the national URL when a geo route
      // cannot be represented by the public URL helpers.
      if (citySlug && path.split('/').at(-1) !== cityPathSegment(citySlug)) continue;

      const normalized = path.replace(/\/$/, '') || '/';
      const indexable = isLandingRouteIndexable({
        landingSlug: provider.landingSlug,
        citySlugForSeo: citySlug,
        offers: candidate.offers,
        hasEditorialSeoText: candidate.hasEditorialSeoText,
      });
      decisions.set(normalized, indexable);
      if (indexable) paths.add(normalized);
    }
  }

  return { paths: [...paths], decisions };
}

export async function buildLandingSitemapV2Paths(
  providers: readonly LandingSitemapProvider[],
): Promise<string[]> {
  return (await buildLandingSitemapV2(providers)).paths;
}
