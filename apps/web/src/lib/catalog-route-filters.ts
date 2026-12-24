import type { PublicCatalogDto } from '@daibilet/contracts/public';
import { CATALOG_PAGE_SIZE_DEFAULT, isCatalogPageSize } from '@daibilet/contracts/catalog';
import { catalogFiltersFromQuery, normalizeCatalogSort, type CatalogFilterValues } from '@/lib/catalog-url';
import {
  catalogFiltersCacheKey,
  parseCatalogPageQuery,
  type CatalogPageQuery,
} from '@/server/catalog-query';

/**
 * Filters fixed by the route rather than by the query string: `/podborki/{intent}/{city}`
 * pages render `date: evening|weekend`, `minPrice/maxPrice` (free/cheap) and `sort`
 * from the intent definition. QA 2026-12-23: the client shell rebuilt its filters
 * from the URL only, so after hydration 9 of 11 intent pages dropped the intent
 * filter (free collections started showing paid events).
 */
export type CatalogRouteFilters = Pick<
  CatalogFilterValues,
  | 'q'
  | 'category'
  | 'tag'
  | 'landing'
  | 'excludeLanding'
  | 'date'
  | 'from'
  | 'to'
  | 'sort'
  | 'minPrice'
  | 'maxPrice'
  | 'ageMax'
>;

/**
 * Merge route filters under the URL filters. Explicit query-string values win so
 * the toolbar keeps working; `sort` only overrides the route default when the URL
 * names it explicitly (`parseCatalogPageQuery` leaves it undefined otherwise).
 */
export function applyCatalogRouteFilters(
  values: CatalogFilterValues,
  route: CatalogRouteFilters | null | undefined,
  options: { urlSortExplicit?: boolean } = {},
): CatalogFilterValues {
  if (!route) return values;
  const maxPrice = route.maxPrice == null ? values.maxPrice
    : values.maxPrice == null ? route.maxPrice : Math.min(route.maxPrice, values.maxPrice);
  const minPrice = route.minPrice ?? values.minPrice ?? (maxPrice === 0 ? 0 : undefined);
  return {
    ...values,
    q: values.q ?? route.q,
    category: values.category ?? route.category,
    tag: values.tag ?? route.tag,
    landing: values.landing ?? route.landing,
    excludeLanding: values.excludeLanding ?? route.excludeLanding,
    date: values.date ?? route.date,
    from: values.from ?? route.from,
    to: values.to ?? route.to,
    // QA 2026-12-24 (owner decision): a paid filter must not override the free
    // intent — route price bounds are a ceiling, the URL may only narrow them.
    minPrice,
    maxPrice,
    ageMax: values.ageMax ?? route.ageMax,
    sort: options.urlSortExplicit
      ? values.sort
      : normalizeCatalogSort(route.sort ?? values.sort),
  };
}

/** Disjoint price bounds mean a known empty intersection, not a widened fetch. */
export function hasEmptyCatalogPriceIntersection(values: { minPrice?: number; maxPrice?: number }): boolean {
  return values.minPrice != null && values.maxPrice != null && values.minPrice > values.maxPrice;
}

/** Local synthetic result for an impossible intersection; never stored in the API cache. */
export function emptyCatalogPriceIntersection(values: { limit?: number }, page: number): PublicCatalogDto {
  const limit = values.limit ?? CATALOG_PAGE_SIZE_DEFAULT;
  return {
    items: [], total: 0, limit, offset: Math.max(0, page - 1) * limit, hasMore: false,
    facets: { cities: [], categories: [], subcategories: [], landings: [], priceSteps: [] },
  };
}

/**
 * Same mapping the client shell uses to turn a parsed URL query into filter
 * values, so SSR and hydration cannot drift apart on a deep link.
 */
export function catalogFilterValuesFromQuery(query: CatalogPageQuery, page: number): CatalogFilterValues {
  return catalogFiltersFromQuery({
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
    page,
  });
}

/** Merged filter values back into the catalog query used by the SSR fetch. */
export function catalogPageQueryFromFilters(values: CatalogFilterValues, page: number): CatalogPageQuery {
  return parseCatalogPageQuery({
    q: values.q,
    city: values.city,
    category: values.category,
    tag: values.tag,
    landing: values.landing,
    excludeLanding: Array.isArray(values.excludeLanding)
      ? values.excludeLanding.join(',')
      : values.excludeLanding,
    date: values.date,
    from: values.from,
    to: values.to,
    sort: values.sort,
    limit: values.limit != null ? String(values.limit) : undefined,
    minPrice: values.minPrice != null ? String(values.minPrice) : undefined,
    maxPrice: values.maxPrice != null ? String(values.maxPrice) : undefined,
    ageMax: values.ageMax != null ? String(values.ageMax) : undefined,
    page: page > 1 ? String(page) : undefined,
  });
}

/**
 * QA 2026-12-24 (PR-2): a deep link like
 * `/podborki/besplatno/moscow?date=today&page=2&sort=time` rendered the intent
 * defaults on the server while the hydrated shell read the query string.
 * Both sides now resolve the query through this one function, so the SSR
 * catalog, its cache key and the client's effective key are identical.
 */
export function resolveIntentCatalogQuery(input: {
  searchParams?: Record<string, string | string[] | undefined> | URLSearchParams | null;
  routeFilters?: CatalogRouteFilters | null;
  city?: string | null;
}): { pageQuery: CatalogPageQuery; queryKey: string } {
  const urlQuery = parseCatalogPageQuery(input.searchParams || {});
  const page = urlQuery.page ?? 1;
  const base = catalogFilterValuesFromQuery(urlQuery, page);
  const merged = applyCatalogRouteFilters(base, input.routeFilters, {
    urlSortExplicit: Boolean(urlQuery.sort),
  });
  const values = { ...merged, city: input.city ?? merged.city };
  return {
    pageQuery: catalogPageQueryFromFilters(values, page),
    queryKey: catalogFiltersCacheKey(values, page),
  };
}
