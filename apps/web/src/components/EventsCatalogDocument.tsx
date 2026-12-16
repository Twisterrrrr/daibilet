import { Suspense } from 'react';
import { toLocalIsoDay } from '@/lib/catalog-date-rail';

import { CatalogShell } from '@/components/CatalogShell.client';
import { EventsCatalogHero } from '@/components/EventsCatalogHero.client';
import {
  EventsCatalogSsrFallback,
  EventsCatalogSsrHero,
  selectEventsCatalogSsrItems,
} from '@/components/EventsCatalogSsrFallback';
import { JsonLdScripts } from '@/components/JsonLdScripts';
import { SiteLayout } from '@/components/SiteLayout';
import { leanCatalogForSsr } from '@/lib/ssr-lean-payloads';
import {
  buildBreadcrumbListJsonLd,
  buildEventsCatalogItemListJsonLd,
} from '@/lib/structured-data';
import { catalogQueryCacheKey, parseCatalogPageQuery } from '@/server/catalog-query';
import { getCachedCatalog } from '@/server/cached-catalog-data';
import { catalogCityQueryValue, matchDestination } from '@/lib/selected-city';
import { getCachedDestinations } from '@/server/cached-public-surfaces';

export type EventsCatalogSearchParams = Record<string, string | string[] | undefined>;

// Render the requested scope, never seed a filtered page from the national feed.
export async function EventsCatalogDocument({ queryParams }: { queryParams?: EventsCatalogSearchParams }) {
  let initialQueryKey = '';
  let initialCityName: string | null | undefined = queryParams ? null : undefined;
  let initialCatalog: Awaited<ReturnType<typeof getCachedCatalog>> | null = null;

  try {
    const pageQuery = parseCatalogPageQuery(queryParams ?? {});
    const city = pageQuery.city?.trim();
    if (city?.toLowerCase() === 'all') {
      pageQuery.city = undefined;
    } else if (city) {
      const { destinations } = await getCachedDestinations();
      pageQuery.city = catalogCityQueryValue(destinations, city);
      initialCityName = matchDestination(destinations, city)?.name ?? null;
    }
    initialQueryKey = catalogQueryCacheKey(pageQuery);
    const raw = await getCachedCatalog(pageQuery);
    // Strip list blurbs / cap facets before they enter the CatalogShell client flight.
    initialCatalog = leanCatalogForSsr(raw);
  } catch {
    initialCatalog = null;
  }

  const itemList = initialCatalog
    ? buildEventsCatalogItemListJsonLd(selectEventsCatalogSsrItems(initialCatalog.items))
    : null;
  const jsonLd = [
    buildBreadcrumbListJsonLd([
      { name: 'Главная', path: '/' },
      { name: 'Афиша', path: '/events' },
    ]),
    ...(itemList ? [itemList] : []),
  ];

  return (
    <>
      <JsonLdScripts blocks={jsonLd} idPrefix="events-catalog-jsonld" />
      <SiteLayout>
      <Suspense
        fallback={<EventsCatalogSsrHero />}
      >
        <EventsCatalogHero initialCityName={initialCityName} />
      </Suspense>
      {/* Mobile: minimal gap hero → search; keep air on sm+. */}
      <div className="container-page pt-2 pb-5 sm:py-6 lg:py-8">
        <Suspense
          fallback={<EventsCatalogSsrFallback catalog={initialCatalog} searchParams={queryParams} />}
        >
          <CatalogShell initialCatalog={initialCatalog} initialQueryKey={initialQueryKey} initialDateRailDay={queryParams ? toLocalIsoDay(new Date()) : undefined} />
        </Suspense>
      </div>
      </SiteLayout>
    </>
  );
}
