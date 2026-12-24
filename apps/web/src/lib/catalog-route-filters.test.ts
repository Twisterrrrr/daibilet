import assert from 'node:assert/strict';
import test from 'node:test';

import { catalogIntentFilterValues, listCatalogIntents } from '@/lib/catalog-intent-routes';
import { buildCatalogHref, catalogFiltersFromQuery } from '@/lib/catalog-url';
import {
  applyCatalogRouteFilters,
  hasEmptyCatalogPriceIntersection,
  emptyCatalogPriceIntersection,
  catalogFilterValuesFromQuery,
  resolveIntentCatalogQuery,
} from '@/lib/catalog-route-filters';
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
  const page = query.page ?? 1;
  const base = catalogFilterValuesFromQuery(query, page);
  const merged = applyCatalogRouteFilters(base, routeFiltersFor(intentSlug), {
    urlSortExplicit: Boolean(query.sort),
  });
  return catalogFiltersCacheKey({ ...merged, city: routeCity }, page);
}

function ssrQueryKey(intentSlug: string, routeCity: string, url: Record<string, string> = {}): string {
  return resolveIntentCatalogQuery({
    searchParams: url,
    routeFilters: routeFiltersFor(intentSlug),
    city: routeCity,
  }).queryKey;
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

// ---------------------------------------------------------------------------
// QA 2026-12-24 (PR-2): deep links must resolve identically on SSR and client
// ---------------------------------------------------------------------------

test('QA deep link: ?date&page&sort renders on the server what hydration would fetch', () => {
  const url = { date: 'today', page: '2', sort: 'time' };
  const server = resolveIntentCatalogQuery({
    searchParams: url,
    routeFilters: routeFiltersFor('besplatno'),
    city: 'moskva',
  });
  assert.equal(server.pageQuery.page, 2);
  assert.equal(server.pageQuery.date, 'today');
  assert.equal(server.pageQuery.sort, 'time');
  assert.equal(server.pageQuery.minPrice, 0, 'route price filter still applies on a deep link');
  assert.equal(server.pageQuery.maxPrice, 0);
  assert.equal(server.pageQuery.city, 'moskva');
  assert.equal(
    server.queryKey,
    clientQueryKey('besplatno', 'moskva', url),
    'the hydrated shell must reuse the SSR catalog instead of refetching a different query',
  );
  assert.notEqual(
    server.queryKey,
    ssrQueryKey('besplatno', 'moskva'),
    'the deep link is a different query than the bare intent page',
  );
});

test('QA deep link: page-only and sort-only links keep SSR/client parity for every intent', () => {
  for (const def of listCatalogIntents()) {
    const urls: Array<Record<string, string>> = [{ page: '3' }, { sort: 'time' }, { date: 'today' }, { page: '2', date: 'weekend' }];
    for (const url of urls) {
      assert.equal(
        resolveIntentCatalogQuery({
          searchParams: url,
          routeFilters: routeFiltersFor(def.intent),
          city: 'sankt-peterburg',
        }).queryKey,
        clientQueryKey(def.intent, 'sankt-peterburg', url),
        `${def.intent} ${JSON.stringify(url)}: SSR and client queries must match`,
      );
    }
  }
});

test('QA deep link: the national intent page (no city) resolves the same query on both sides', () => {
  const url = { date: 'today', page: '2', sort: 'time' };
  const server = resolveIntentCatalogQuery({
    searchParams: url,
    routeFilters: routeFiltersFor('segodnya-vecherom'),
  });
  assert.equal(server.pageQuery.page, 2);
  assert.equal(server.pageQuery.city, undefined);
  assert.equal(server.pageQuery.date, 'today');
  assert.equal(server.queryKey, clientQueryKey('segodnya-vecherom', '', url));
});

// ---------------------------------------------------------------------------
// QA 2026-12-24: explicit ?sort=time must survive the link serializer
// ---------------------------------------------------------------------------

test('QA sort round-trip: an explicit ?sort=time survives intent link generation', () => {
  const routeFilters = routeFiltersFor('besplatno');
  assert.equal(routeFilters.sort, 'popular', 'the free intent sorts by popular by default');

  const server = resolveIntentCatalogQuery({
    searchParams: { sort: 'time' },
    routeFilters,
    city: 'moskva',
  });
  assert.equal(server.pageQuery.sort, 'time');

  const merged = { ...server.pageQuery };
  const href = buildCatalogHref(
    {
      date: merged.date,
      minPrice: merged.minPrice,
      maxPrice: merged.maxPrice,
      sort: merged.sort,
      page: merged.page,
    },
    { pathname: '/podborki/besplatno/moscow', omitCity: true, defaultSort: routeFilters.sort },
  );
  assert.match(href, /[?&]sort=time\b/, 'the explicit sort must be serialized into the link');

  // Round-trip: the generated link resolves to the same sort on both sides.
  const search = new URL(href, 'https://daibilet.ru').searchParams;
  const again = resolveIntentCatalogQuery({
    searchParams: Object.fromEntries(search.entries()),
    routeFilters,
    city: 'moskva',
  });
  assert.equal(again.pageQuery.sort, 'time');
  assert.equal(again.queryKey, server.queryKey);
});

test('QA sort round-trip: without the route default the old serializer drops sort=time back to popular', () => {
  const routeFilters = routeFiltersFor('besplatno');
  const href = buildCatalogHref(
    { sort: 'time' },
    { pathname: '/podborki/besplatno/moscow', omitCity: true },
  );
  assert.equal(/sort=/.test(href), false, 'sort=time equals the global default and is omitted');
  const resolved = resolveIntentCatalogQuery({
    searchParams: Object.fromEntries(new URL(href, 'https://daibilet.ru').searchParams.entries()),
    routeFilters,
  });
  assert.equal(resolved.pageQuery.sort, 'popular', 'the click silently falls back to the route sort');
});

test('QA free intent: a paid price filter in the URL cannot override the free intent', () => {
  const routeFilters = routeFiltersFor('besplatno');
  const server = resolveIntentCatalogQuery({
    searchParams: { minPrice: '500', maxPrice: '5000' },
    routeFilters,
    city: 'moskva',
  });
  assert.equal(server.pageQuery.minPrice, 0, 'free intent keeps minPrice = 0');
  assert.equal(server.pageQuery.maxPrice, 0, 'free intent keeps maxPrice = 0');

  // The cheap intent only caps the ceiling: a URL may narrow it, not widen it.
  const cheap = resolveIntentCatalogQuery({
    searchParams: { minPrice: '500', maxPrice: '9000' },
    routeFilters: routeFiltersFor('do-2000'),
  });
  assert.equal(cheap.pageQuery.minPrice, 500, 'narrowing inside the bound is allowed');
  assert.equal(cheap.pageQuery.maxPrice, 2000, 'the route ceiling is not widened by the URL');
});

test('independent QA: cheap ceiling narrows, zero is free, disjoint is locally empty', () => {
  const route = routeFiltersFor('do-2000');
  const resolve = (searchParams: Record<string,string>) =>
    resolveIntentCatalogQuery({ searchParams, routeFilters: route, city: 'moskva' });
  const narrow = resolve({maxPrice:'500'});
  assert.equal(narrow.pageQuery.maxPrice,500);
  assert.equal(narrow.queryKey,clientQueryKey('do-2000','moskva',{maxPrice:'500'}));
  assert.equal(resolve({maxPrice:'9000'}).pageQuery.maxPrice,2000);
  assert.equal(resolve({maxPrice:'0'}).pageQuery.maxPrice,0);
  assert.equal(resolve({maxPrice:'0'}).pageQuery.minPrice,0);
  const disjoint = resolve({minPrice:'2500',maxPrice:'9000',page:'2'});
  assert.equal(disjoint.pageQuery.maxPrice,2000);
  assert.equal(disjoint.pageQuery.minPrice,2500);
  assert.equal(hasEmptyCatalogPriceIntersection(disjoint.pageQuery),true);
  const empty = emptyCatalogPriceIntersection(disjoint.pageQuery,disjoint.pageQuery.page);
  assert.deepEqual(empty.items,[]);
  assert.equal(empty.total,0);
  assert.equal(empty.hasMore,false);
  assert.equal(empty.offset,disjoint.pageQuery.limit);
  assert.equal(resolveIntentCatalogQuery({searchParams:{minPrice:'2500'},routeFilters:routeFiltersFor('besplatno')}).pageQuery.minPrice,0);
});
