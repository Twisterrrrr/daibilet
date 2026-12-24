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
import { SITE_TIME_ZONE } from '@/lib/datetime';
import { resolveIntentCatalogQuery } from '@/lib/catalog-route-filters';
import { resolveLandingCityName } from '@/lib/landing-city';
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
import { countWeekendOffers, loadRenderableWeekendCollection, resolveWeekendSeoOffers } from '@/server/weekend-collection';

export const revalidate = 300;

type PageProps = {
  params: Promise<{ intent: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

async function resolveCityLabel(citySlug?: string | null) {
  const slug = String(citySlug || '').trim();
  if (!slug || slug === 'all') return { citySlug: null as string | null, cityName: null as string | null };
  const fromMap = resolveLandingCityName(slug);
  if (fromMap) return { citySlug: slug, cityName: fromMap };
  try {
    const destinations = await getCachedDestinations();
    const match = (destinations.destinations || []).find(
      (item) => item.slug === slug || item.sourceSlug === slug,
    );
    return {
      citySlug: match?.slug || slug,
      cityName: match?.name || slug,
    };
  } catch {
    return { citySlug: slug, cityName: slug };
  }
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { intent: raw } = await params;
  const intent = resolveCatalogIntent(raw);
  if (!intent) return { title: pageTitle('Подборка не найдена') };

  const filters = catalogIntentFilterValues(intent);
  const pageQuery = parseCatalogPageQuery({
    date: filters.date,
    minPrice: filters.minPrice != null ? String(filters.minPrice) : undefined,
    maxPrice: filters.maxPrice != null ? String(filters.maxPrice) : undefined,
    sort: filters.sort,
  });

  // QA 2026-12-24: an incomplete weekend read falls back to the documented
  // `date=weekend` preset count; if both reads fail the count is unknown (null)
  // and rendering must fail rather than publishing a false index/noindex decision.
  let offers = 0;
  if (intent.intent === 'na-vyhodnye') {
    const weekendOffers = await resolveWeekendSeoOffers({
      weekend: () => countWeekendOffers({ timeZone: SITE_TIME_ZONE }),
      preset: async () => {
        const catalog = await getCachedCatalog(pageQuery);
        return catalog?.total;
      },
    });
    if (weekendOffers == null) throw new Error('weekend-seo-count-unavailable');
    offers = weekendOffers;
  } else {
    try {
      const catalog = await getCachedCatalog(pageQuery);
      offers = catalog?.total ?? catalog?.items?.length ?? 0;
    } catch {
      offers = 0;
    }
  }

  const path = catalogIntentPath(intent.intent);
  const decision = evaluateListingIndexability({ offers });
  const weekendSeo =
    intent.intent === 'na-vyhodnye'
      ? buildWeekendIntentSeo({
          cityName: null,
          window: resolveWeekendWindows(new Date(), SITE_TIME_ZONE).current,
        })
      : null;
  const title =
    weekendSeo?.title ??
    `${intent.label} ${new Date().getFullYear()} - купить билеты, расписание и цены на Дайбилет`;
  const description = weekendSeo?.description ?? intent.description;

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

export default async function PodborkiIntentPage({ params, searchParams }: PageProps) {
  const { intent: raw } = await params;
  const intent = resolveCatalogIntent(raw);
  if (!intent) notFound();
  const canonicalIntent = canonicalCatalogIntentSlug(raw);
  if (canonicalIntent && raw !== canonicalIntent) permanentRedirect(catalogIntentPath(canonicalIntent));

  const { citySlug, cityName } = await resolveCityLabel(null);

  if (intent.intent === 'na-vyhodnye') {
    const collection = await loadRenderableWeekendCollection({ timeZone: SITE_TIME_ZONE });
    const seo = buildWeekendIntentSeo({ cityName: null, window: collection.windows.current });
    return (
      <SiteLayout>
        <WeekendCollectionView
          intent={intent}
          citySlug={citySlug}
          cityName={cityName}
          collection={collection}
          heroTitle={seo.h1}
          heroDescription={seo.description}
        />
      </SiteLayout>
    );
  }

  // QA 2026-12-24: the national intent page resolves a deep link the same way
  // as the city one, so SSR and hydration stay on one query.
  const { pageQuery, queryKey } = resolveIntentCatalogQuery({
    searchParams: searchParams ? await searchParams : null,
    routeFilters: catalogIntentFilterValues(intent),
  });

  return (
    <SiteLayout>
      <IntentCollectionView
        intent={intent}
        citySlug={citySlug}
        cityName={cityName}
        pageQuery={pageQuery}
        initialQueryKey={queryKey}
      />
    </SiteLayout>
  );
}
