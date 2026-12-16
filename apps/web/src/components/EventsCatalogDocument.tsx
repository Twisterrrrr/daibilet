import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PreparedEventImagesProvider } from '@/components/PreparedEventImages.client';
import { selectPreparedEventImages } from '@/lib/prepared-event-preview';
import { resolveEventCardPrimaryImage } from '@/lib/event-card-image';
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

  const imagesPath = process.env.DAIBILET_EVENT_PREVIEW_MANIFEST ?? resolve(process.cwd(), process.env.DAIBILET_NEXT_DIST_DIR || '.next', 'daibilet-event-previews.json');
  const firstCards = selectEventsCatalogSsrItems(initialCatalog?.items ?? []);
  let imageManifest: unknown;
  if (imagesPath && firstCards.length) {
    try {
      if ((await stat(imagesPath)).size <= 1024 * 1024) {
        imageManifest = JSON.parse(await readFile(imagesPath, 'utf8'));
      }
    } catch { /* Unavailable previews must not prevent reading the catalog. */ }
  }
  const preparedImages = selectPreparedEventImages(
    imageManifest,
    firstCards.slice(0, 9).map(item => ({ id: item.id, source: resolveEventCardPrimaryImage(item) })),
  );

  const itemList = initialCatalog
    ? buildEventsCatalogItemListJsonLd(firstCards)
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
        <PreparedEventImagesProvider images={preparedImages}>
        <Suspense
          fallback={<EventsCatalogSsrFallback catalog={initialCatalog} searchParams={queryParams} />}
        >
          <CatalogShell initialCatalog={initialCatalog} initialQueryKey={initialQueryKey} initialDateRailDay={queryParams ? toLocalIsoDay(new Date()) : undefined} />
        </Suspense>
        </PreparedEventImagesProvider>
      </div>
      </SiteLayout>
    </>
  );
}
