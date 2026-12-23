import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';

import { IntentCollectionView } from '@/components/IntentCollectionView';
import { SiteLayout } from '@/components/SiteLayout';
import { WeekendCollectionView } from '@/components/WeekendCollectionView';
import {
  catalogIntentFilterValues,
  catalogIntentPath,
  canonicalCatalogIntentSlug,
  resolveCatalogIntent,
} from '@/lib/catalog-intent-routes';
import { resolveCityTimeZone } from '@/lib/city-timezone';
import { resolveIntentCatalogQuery } from '@/lib/catalog-route-filters';
import { resolveLandingCityName } from '@/lib/landing-city';
import { normalizeKnownCitySlug } from '@/lib/landing-routes';
import { isPodborkiSeoPilotCitySlug } from '@/lib/podborki-city-seo';
import { getLandingSeo } from '@/lib/seo/get-landing-seo';
import {
  buildCategoryCityMetaDescription,
  buildCategoryCityMetaTitle,
  evaluateListingIndexability,
  robotsForListingIndexability,
} from '@/lib/seo-listing-meta';
import { buildShareMetadata, pageTitle } from '@/lib/seo-meta';
import { buildWeekendIntentSeo } from '@/lib/weekend-seo';
import { resolveWeekendWindows } from '@/lib/weekend-window';
import { parseCatalogPageQuery } from '@/server/catalog-query';
import { getCachedCatalog } from '@/server/cached-catalog-data';
import { getCachedDestinations } from '@/server/cached-public-surfaces';
import { resolveCatalogCityApiSlug } from '@/server/city-catalog-slug';
import { findSeoOverride } from '@/server/seo-override';
import { countWeekendOffers, loadWeekendCollection } from '@/server/weekend-collection';

export const revalidate = 300;

type PageProps = {
  params: Promise<{ intent: string; city: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

async function resolveCityLabel(citySlug?: string | null) {
  const raw = String(citySlug || '').trim();
  if (!raw || raw === 'all') {
    return { citySlug: null as string | null, cityName: null as string | null, apiCitySlug: null as string | null };
  }
  const slug = normalizeKnownCitySlug(raw) || raw;
  const fromMap = resolveLandingCityName(slug) || resolveLandingCityName(raw);
  if (fromMap) {
    return {
      citySlug: slug,
      cityName: fromMap,
      apiCitySlug: await resolveCatalogCityApiSlug(slug),
    };
  }
  try {
    const destinations = await getCachedDestinations();
    const match = (destinations.destinations || []).find(
      (item) =>
        item.slug === slug ||
        item.sourceSlug === slug ||
        item.slug === raw ||
        item.sourceSlug === raw ||
        item.name === raw,
    );
    const resolvedSlug = normalizeKnownCitySlug(match?.slug || match?.sourceSlug || slug) || match?.slug || slug;
    return {
      citySlug: resolvedSlug,
      cityName: match?.name || slug,
      apiCitySlug: await resolveCatalogCityApiSlug(resolvedSlug),
    };
  } catch {
    return {
      citySlug: slug,
      cityName: slug,
      apiCitySlug: await resolveCatalogCityApiSlug(slug),
    };
  }
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { intent: raw, city: cityRaw } = await params;
  const intent = resolveCatalogIntent(raw);
  if (!intent) return { title: pageTitle('Подборка не найдена') };

  const { citySlug, cityName, apiCitySlug } = await resolveCityLabel(decodeURIComponent(cityRaw));
  if (!citySlug || !cityName) return { title: pageTitle(intent.title) };

  const filters = catalogIntentFilterValues(intent);
  const pageQuery = parseCatalogPageQuery({
    // `/api/public/events?city=` matches the stored destination slug
    // (`moskva`, `sankt-peterburg`, `nizhniy-novgorod`), not the public URL slug.
    city: apiCitySlug || citySlug,
    date: filters.date,
    minPrice: filters.minPrice != null ? String(filters.minPrice) : undefined,
    maxPrice: filters.maxPrice != null ? String(filters.maxPrice) : undefined,
    sort: filters.sort,
  });

  // QA 2026-12-24: an incomplete weekend read is "unknown": never a false zero
  // and never a forced index. Fall back to the documented `date=weekend` preset
  // count (the pre-weekend source of truth); only a fully failed read lands on 0
  // like any other intent page.
  let offers = 0;
  if (intent.intent === 'na-vyhodnye') {
    let weekendOffers: number | null = null;
    try {
      // QA 2026-12-23: the SEO count must be the same number the landing
      // renders (both concrete weekend windows), not the `date=weekend` preset.
      weekendOffers = await countWeekendOffers({
        apiCitySlug: apiCitySlug || citySlug,
        timeZone: resolveCityTimeZone(cityName),
      });
    } catch {
      weekendOffers = null;
    }
    if (weekendOffers != null) {
      offers = weekendOffers;
    } else {
      try {
        const catalog = await getCachedCatalog(pageQuery);
        offers = catalog?.total ?? catalog?.items?.length ?? 0;
      } catch {
        offers = 0;
      }
    }
  } else {
    try {
      const catalog = await getCachedCatalog(pageQuery);
      offers = catalog?.total ?? catalog?.items?.length ?? 0;
    } catch {
      offers = 0;
    }
  }

  const path = catalogIntentPath(intent.intent, citySlug);
  const isPilot = isPodborkiSeoPilotCitySlug(citySlug);
  const dbOverride = isPilot ? await findSeoOverride(citySlug, intent.intent) : null;
  const templated = getLandingSeo({
    citySlug,
    landingSlug: intent.intent,
    dbOverride,
  });

  // Pilot / template hit → use matrix title/desc; else keep listing meta helpers.
  const useTemplate = templated.source === 'template' || templated.source === 'override';
  const weekendSeo =
    intent.intent === 'na-vyhodnye'
      ? buildWeekendIntentSeo({
          cityName,
          window: resolveWeekendWindows(new Date(), resolveCityTimeZone(cityName)).current,
        })
      : null;
  const title =
    weekendSeo?.title ??
    (useTemplate
      ? `${pageTitle(templated.title)} | Дайбилет`
      : buildCategoryCityMetaTitle({
          categoryTitle: intent.label,
          cityName,
        }));
  const description =
    weekendSeo?.description ??
    (useTemplate
      ? templated.description
      : buildCategoryCityMetaDescription({
          seekCategory: intent.label.charAt(0).toLowerCase() + intent.label.slice(1),
          categoryTitle: intent.label,
          cityName,
        }));

  const decision = evaluateListingIndexability({
    offers,
    stablePilotIndex: isPilot,
    // Intent pages always have H1 + seoBody skeleton; for pilot cities keep index even at 0.
    hasSeoSkeleton: isPilot,
  });

  return {
    title: { absolute: title },
    description,
    alternates: { canonical: path },
    robots: robotsForListingIndexability(decision.indexable),
    ...buildShareMetadata({
      title,
      description,
      path,
    }),
  };
}

export default async function PodborkiIntentCityPage({ params, searchParams }: PageProps) {
  const { intent: raw, city: cityRaw } = await params;
  const intent = resolveCatalogIntent(raw);
  if (!intent) notFound();
  const decodedCity = decodeURIComponent(cityRaw);
  const canonicalIntent = canonicalCatalogIntentSlug(raw);
  if (canonicalIntent && raw !== canonicalIntent) {
    permanentRedirect(catalogIntentPath(canonicalIntent, decodedCity));
  }

  const { citySlug, cityName, apiCitySlug } = await resolveCityLabel(decodedCity);
  if (!citySlug) notFound();

  // Alias city segment → SEO path canon (Group E self-canonical).
  const rawNorm = String(decodedCity || '').trim().toLowerCase();
  if (citySlug !== rawNorm) {
    permanentRedirect(catalogIntentPath(intent.intent, citySlug));
  }

  // QA 2026-12-24: a deep link (?date/page/sort) must render on the server
  // exactly what the hydrated shell would fetch, not the intent defaults.
  const { pageQuery, queryKey } = resolveIntentCatalogQuery({
    searchParams: searchParams ? await searchParams : null,
    routeFilters: catalogIntentFilterValues(intent),
    city: apiCitySlug || citySlug,
  });

  const isPilot = isPodborkiSeoPilotCitySlug(citySlug);
  const dbOverride = isPilot ? await findSeoOverride(citySlug, intent.intent) : null;
  const templated = getLandingSeo({
    citySlug,
    landingSlug: intent.intent,
    dbOverride,
  });
  const useTemplate = templated.source === 'template' || templated.source === 'override';

  if (intent.intent === 'na-vyhodnye') {
    const timeZone = resolveCityTimeZone(cityName);
    const collection = await loadWeekendCollection({
      apiCitySlug: apiCitySlug || citySlug,
      timeZone,
    });
    const seo = buildWeekendIntentSeo({ cityName, window: collection.windows.current });
    return (
      <SiteLayout>
        <WeekendCollectionView
          intent={intent}
          citySlug={citySlug}
          cityName={cityName}
          catalogCity={apiCitySlug || citySlug}
          collection={collection}
          heroTitle={seo.h1}
          heroDescription={seo.description}
          seoText={templated.seoText}
        />
      </SiteLayout>
    );
  }

  return (
    <SiteLayout>
      <IntentCollectionView
        intent={intent}
        citySlug={citySlug}
        cityName={cityName}
        catalogCity={apiCitySlug || citySlug}
        pageQuery={pageQuery}
        initialQueryKey={queryKey}
        heroTitle={useTemplate ? templated.h1 : undefined}
        heroDescription={useTemplate ? templated.description : undefined}
        seoText={templated.seoText}
      />
    </SiteLayout>
  );
}
