import { normalizeCatalogSort, type CatalogFilterValues } from '@/lib/catalog-url';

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
    minPrice: values.minPrice ?? route.minPrice,
    maxPrice: values.maxPrice ?? route.maxPrice,
    ageMax: values.ageMax ?? route.ageMax,
    sort: options.urlSortExplicit
      ? values.sort
      : normalizeCatalogSort(route.sort ?? values.sort),
  };
}
