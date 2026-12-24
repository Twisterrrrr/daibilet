import Link from 'next/link';
import { Suspense } from 'react';

import { CatalogShell } from '@/components/CatalogShell.client';
import { SectionPageHero } from '@/components/PageBreadcrumbs';
import type { CatalogIntentDefinition } from '@/lib/catalog-intent-routes';
import { catalogIntentPath, catalogIntentFilterValues, formatIntentSeoBody, listCatalogIntents } from '@/lib/catalog-intent-routes';
import { emptyCatalogPriceIntersection, hasEmptyCatalogPriceIntersection } from '@/lib/catalog-route-filters';
import { sanitizeEventHtml } from '@/lib/event-description-format';
import { cityHref } from '@/lib/routes';
import type { CatalogPageQuery } from '@/server/catalog-query';
import { catalogQueryCacheKey } from '@/server/catalog-query';
import { getCachedCatalog } from '@/server/cached-catalog-data';

export async function IntentCollectionView({
  intent,
  citySlug,
  cityName,
  catalogCity,
  pageQuery,
  initialQueryKey,
  heroTitle,
  heroDescription,
  seoText,
}: {
  intent: CatalogIntentDefinition;
  /** Public URL slug (SEO path canon) used for links and breadcrumbs. */
  citySlug?: string | null;
  cityName?: string | null;
  /** City key accepted by `/api/public/events?city=` (`moskva`, `sankt-peterburg`, …). */
  catalogCity?: string | null;
  pageQuery: CatalogPageQuery;
  /**
   * Client cache key for the SSR catalog. Built by `resolveIntentCatalogQuery`
   * so a deep link (date/page/sort) resolves identically on both sides.
   */
  initialQueryKey?: string;
  /** Template / SeoOverride H1 when present. */
  heroTitle?: string | null;
  heroDescription?: string | null;
  /** Optional DB customText (HTML) below catalog. */
  seoText?: string | null;
}) {
  let initialCatalog: Awaited<ReturnType<typeof getCachedCatalog>> | null = null;
  try {
    initialCatalog = hasEmptyCatalogPriceIntersection(pageQuery)
      ? emptyCatalogPriceIntersection(pageQuery, pageQuery.page)
      : await getCachedCatalog(pageQuery);
  } catch {
    initialCatalog = null;
  }

  const eventsCount = initialCatalog?.total ?? initialCatalog?.items?.length ?? 0;
  const seoBody = formatIntentSeoBody(intent, { cityName, eventsCount });
  const siblings = listCatalogIntents().filter((item) => item.intent !== intent.intent);
  // City hub links must hit the canonical `/cities/{slug}` (public spellings such
  // as `saint-petersburg` 301 to `sankt-peterburg`), so prefer the catalog key.
  const cityHubSlug = catalogCity || citySlug || '';
  const crumbs = [
    { label: 'Главная', href: '/' },
    { label: 'Подборки', href: '/podborki' },
    ...(citySlug && cityName
      ? [{ label: cityName, href: cityHref({ name: cityName, slug: cityHubSlug }) }]
      : []),
    {
      label: intent.label,
    },
  ];
  const titleText =
    String(heroTitle || '').trim() ||
    `${intent.label}${cityName ? ` · ${cityName}` : ''}`;
  const descriptionText = String(heroDescription || '').trim() || intent.description;

  return (
    <>
      <SectionPageHero breadcrumbs={crumbs} title={titleText} description={descriptionText}>
        {siblings.length ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {siblings.map((item) => (
              <Link
                key={item.intent}
                href={catalogIntentPath(item.intent, citySlug)}
                className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:border-primary/40 hover:text-primary-700"
              >
                {item.label}
              </Link>
            ))}
          </div>
        ) : null}
      </SectionPageHero>

      <div className="container-page py-8">
        <Suspense
          fallback={
            <div className="space-y-6">
              <div className="h-10 w-64 animate-pulse rounded-lg bg-slate-100" />
              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-4">
                {Array.from({ length: 8 }).map((_, index) => (
                  <div key={index} className="h-72 animate-pulse rounded-xl bg-slate-100" />
                ))}
              </div>
            </div>
          }
        >
          <CatalogShell
            initialCatalog={initialCatalog}
            initialQueryKey={initialQueryKey || catalogQueryCacheKey(pageQuery)}
            routeCity={catalogCity || undefined}
            basePath={catalogIntentPath(intent.intent, citySlug)}
            routeFilters={catalogIntentFilterValues(intent)}
          />
        </Suspense>

        <section className="mt-12 max-w-3xl border-t border-slate-200 pt-10">
          <h2 className="text-xl font-bold text-slate-900">О подборке</h2>
          <p className="mt-4 text-sm leading-7 text-slate-600">{seoBody}</p>
          {seoText ? (
            <div
              className="prose prose-slate mt-6 max-w-none text-sm leading-relaxed text-slate-600"
              dangerouslySetInnerHTML={{ __html: sanitizeEventHtml(seoText) }}
            />
          ) : null}
          <p className="mt-4 text-sm text-slate-500">
            Нужен полный каталог с произвольными фильтрами?{' '}
            <Link href="/events" className="font-semibold text-primary-700 hover:underline">
              Открыть все события
            </Link>
            .
          </p>
        </section>
      </div>
    </>
  );
}
