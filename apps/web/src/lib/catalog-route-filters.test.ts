import assert from 'node:assert/strict';
import test from 'node:test';

import { catalogIntentFilterValues, listCatalogIntents } from '@/lib/catalog-intent-routes';
import { catalogFiltersFromQuery } from '@/lib/catalog-url';
import { isCatalogPageSize } from '@daibilet/contracts/catalog';
import { applyCatalogRouteFilters } from '@/lib/catalog-route-filters';
import {
  catalogFiltersCacheKey,
  catalogQueryCacheKey,
  parseCatalogPageQuery,
} from '@/server/catalog-query';

/**
 * QA 2026-12-23 (PR-2): after hydration the intent pages rebuilt their filters
 * from the URL only, so 9 of 11 `/podborki/{intent}/{city}` pages dropped the
 * intent filter (free collections started showing paid events). These tests pin
 * the SSR catalog key against the client key the hydrated shell computes.
 */

function defFor(intentSlug: string) {
  const def = listCatalogIntents().find((item) => item.intent === intentSlug);
  assert.ok(def, `unknown intent ${intentSlug}`);
  return def;
}

function routeFiltersFor(intentSlug: string) {
  return catalogIntentFilterValues(defFor(intentSlug));
}

function clientQueryKey(intentSlug: string, routeCity: string, url: Record<string, string> = {}): string {
  const query = parseCatalogPageQuery(url);
  const base = catalogFiltersFromQuery({
    q: query.q,
    city: query.city,
    category: query.category,
    landing: query.landing,
    excludeLanding: query.excludeLanding,
    date: query.date,
    from: query.from,
    to: query.to,
    sort: query.sort,
    limit: query.limit != null && isCatalogPageSize(query.limit) ? query.limit : undefined,
    minPrice: query.minPrice,
    maxPrice: query.maxPrice ?? query.priceMax,
    ageMax: query.ageMax,
    page: 1,
  });
  const merged = applyCatalogRouteFilters(base, routeFiltersFor(intentSlug), {
    urlSortExplicit: Boolean(query.sort),
  });
  return catalogFiltersCacheKey({ ...merged, city: routeCity }, 1);
}

function ssrQueryKey(intentSlug: string, routeCity: string): string {
  const filters = routeFiltersFor(intentSlug);
  return catalogQueryCacheKey(
    parseCatalogPageQuery({
      city: routeCity,
      date: filters.date,
      minPrice: filters.minPrice != null ? String(filters.minPrice) : undefined,
      maxPrice: filters.maxPrice != null ? String(filters.maxPrice) : undefined,
      sort: filters.sort,
    }),
  );
}

test('QA: free intent keeps minPrice/maxPrice after hydration (paid events leak stopped)', () => {
  const values = applyCatalogRouteFilters(
    catalogFiltersFromQuery({ page: 1 }),
    routeFiltersFor('besplatno'),
  );
  assert.equal(values.minPrice, 0);
  assert.equal(values.maxPrice, 0);
  assert.equal(values.sort, 'popular');
});

test('QA: evening intent keeps date=evening and weekend keeps date=weekend', () => {
  const evening = applyCatalogRouteFilters(
    catalogFiltersFromQuery({ page: 1 }),
    routeFiltersFor('segodnya-vecherom'),
  );
  assert.equal(evening.date, 'evening');
  assert.equal(evening.sort, 'time');

  const weekend = applyCatalogRouteFilters(
    catalogFiltersFromQuery({ page: 1 }),
    routeFiltersFor('na-vyhodnye'),
  );
  assert.equal(weekend.date, 'weekend');
  assert.equal(weekend.sort, 'popular');
});

test('QA: cheap intent keeps the 2000 RUB ceiling and price_asc sort', () => {
  const cheap = applyCatalogRouteFilters(
    catalogFiltersFromQuery({ page: 1 }),
    routeFiltersFor('do-2000'),
  );
  assert.equal(cheap.maxPrice, 2000);
  assert.equal(cheap.minPrice, undefined);
  assert.equal(cheap.sort, 'price_asc');
});

test('QA: explicit URL filters still win (toolbar sort/date keep working)', () => {
  const fromUrl = catalogFiltersFromQuery({ date: 'today', sort: 'price_desc', page: 1 });
  const merged = applyCatalogRouteFilters(fromUrl, routeFiltersFor('besplatno'), {
    urlSortExplicit: true,
  });
  assert.equal(merged.date, 'today');
  assert.equal(merged.sort, 'price_desc');
  assert.equal(merged.maxPrice, 0, 'route price filter is still applied when the URL does not set it');
});

test('QA: without route filters nothing changes', () => {
  const base = catalogFiltersFromQuery({ page: 1 });
  assert.deepEqual(applyCatalogRouteFilters(base, null), base);
});

test('QA: every intent x city keeps the SSR catalog key after hydration (no intent drop, no refetch)', () => {
  for (const def of listCatalogIntents()) {
    for (const routeCity of ['moskva', 'sankt-peterburg', 'nizhniy-novgorod', 'kazan']) {
      assert.equal(
        clientQueryKey(def.intent, routeCity),
        ssrQueryKey(def.intent, routeCity),
        `${def.intent}/${routeCity}: hydrated client key must equal the SSR catalog key`,
      );
    }
  }
});

test('QA: the repro is real — without route filters the free intent key no longer matches the SSR one', () => {
  const withoutRoute = catalogFiltersCacheKey(
    { ...catalogFiltersFromQuery({ page: 1 }), city: 'moskva' },
    1,
  );
  assert.notEqual(withoutRoute, ssrQueryKey('besplatno', 'moskva'));
});
