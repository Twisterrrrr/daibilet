import { CATALOG_PAGE_SIZE_DEFAULT, CATALOG_PAGE_SIZES, type CatalogPageSize } from '@daibilet/contracts/catalog';
import { canonicalCitySlug } from './routes';

export type CatalogSort = 'time' | 'price' | 'price_asc' | 'price_desc' | 'popular' | 'departing_soon' | 'random';

/** Default `/events` order: nearest session first. Matches the sort select. */
export const CATALOG_SORT_DEFAULT: CatalogSort = 'time';

export interface CatalogFilterValues {
  q?: string;
  city?: string;
  category?: string;
  tag?: string;
  landing?: string;
  /** Hide sessions that carry these landing slugs (standup, river-cruises, …). */
  excludeLanding?: string[] | string;
  date?: string;
  from?: string;
  to?: string;
  sort?: CatalogSort;
  limit?: CatalogPageSize;
  minPrice?: number;
  maxPrice?: number;
  ageMax?: number;
  page?: number;
}

export const NEW_YEAR_CATALOG_LANDING = 'new-year';

export function setNewYearCatalogFilter(values: CatalogFilterValues, enabled: boolean): CatalogFilterValues {
  if (!enabled && values.landing !== NEW_YEAR_CATALOG_LANDING) return values;
  const excluded = normalizeExcludeLandingParam(values.excludeLanding).filter((slug) => slug !== NEW_YEAR_CATALOG_LANDING);
  return {
    ...values,
    landing: enabled ? NEW_YEAR_CATALOG_LANDING : undefined,
    excludeLanding: enabled ? excluded.length ? excluded : undefined : values.excludeLanding,
    page: undefined,
  };
}

export function normalizeExcludeLandingParam(raw?: string[] | string | null): string[] {
  if (raw == null || raw === '') return [];
  const parts = Array.isArray(raw)
    ? raw.flatMap((item) => String(item).split(','))
    : String(raw).split(',');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const slug = String(part || '').trim().toLowerCase();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
  }
  return out.slice(0, 12);
}

export const CATALOG_SORT_OPTIONS: Array<{ value: CatalogSort; label: string }> = [
  { value: 'time', label: 'Ближайшие' },
  { value: 'popular', label: 'Популярные' },
  { value: 'price_asc', label: 'Дешевле' },
  { value: 'price_desc', label: 'Дороже' },
  { value: 'departing_soon', label: 'Скоро начало' },
];

/** Legacy `price` is cheapest-first. */
export function normalizeCatalogSort(
  sort: CatalogSort | string | null | undefined,
): CatalogSort {
  const value = String(sort || '').trim();
  if (value === 'price') return 'price_asc';
  if (CATALOG_SORT_OPTIONS.some((option) => option.value === value)) return value as CatalogSort;
  return CATALOG_SORT_DEFAULT;
}

/** Resolve which option to show when URL has no sort (server default = time). */
export function resolveCatalogSortSelectValue(
  sort: CatalogSort | string | null | undefined,
): CatalogSort {
  return normalizeCatalogSort(sort);
}

export const CATALOG_DATE_OPTIONS = [
  /** Short label: mobile select truncates «Любая дата» to «Люб». */
  { value: 'all', label: 'Дата' },
  { value: 'today', label: 'Сегодня' },
  { value: 'tomorrow', label: 'Завтра' },
  { value: 'weekend', label: 'На выходных' },
  { value: 'evening', label: 'Вечером' },
] as const;

export const AGE_FILTER_OPTIONS = [
  { value: -1, label: 'Любой возраст' },
  { value: 0, label: '0+' },
  { value: 6, label: '6+' },
  { value: 12, label: '12+' },
  { value: 16, label: '16+' },
  { value: 18, label: '18+' },
] as const;

export function catalogFiltersFromQuery(query: CatalogFilterValues): CatalogFilterValues {
  const excludeLanding = normalizeExcludeLandingParam(query.excludeLanding);
  return {
    q: query.q || undefined,
    city: query.city && query.city !== 'all' ? query.city : undefined,
    category: query.category && query.category !== 'all' ? query.category : undefined,
    tag: query.tag && query.tag !== 'all' ? query.tag : undefined,
    landing: query.landing && query.landing !== 'all' ? query.landing : undefined,
    excludeLanding: excludeLanding.length ? excludeLanding : undefined,
    date: query.date && query.date !== 'all' ? query.date : undefined,
    from: query.from || undefined,
    to: query.to || undefined,
    sort: normalizeCatalogSort(query.sort),
    limit: query.limit && CATALOG_PAGE_SIZES.includes(query.limit) ? query.limit : CATALOG_PAGE_SIZE_DEFAULT,
    minPrice: query.minPrice,
    maxPrice: query.maxPrice,
    ageMax: query.ageMax != null && query.ageMax >= 0 ? query.ageMax : undefined,
    page: query.page && query.page > 1 ? query.page : undefined,
  };
}

export function buildCatalogHref(
  values: CatalogFilterValues,
  options: { pathname?: string; omitCity?: boolean; defaultSort?: CatalogSort | string | null } = {},
): string {
  const params = new URLSearchParams();

  if (values.q?.trim()) params.set('q', values.q.trim());
  if (values.city && !options.omitCity) params.set('city', values.city);
  if (values.category) params.set('category', values.category);
  if (values.tag) params.set('tag', values.tag);
  if (values.landing) params.set('landing', values.landing);
  const excludeLanding = normalizeExcludeLandingParam(values.excludeLanding);
  if (excludeLanding.length) params.set('excludeLanding', excludeLanding.join(','));
  if (values.date) params.set('date', values.date);
  if (values.from) params.set('from', values.from);
  if (values.to) params.set('to', values.to);
  // QA 2026-12-24: on an intent landing the route default sort may differ from
  // `time`; an explicit `?sort=time` must survive the next link click instead of
  // silently falling back to the route sort (e.g. `popular`).
  const effectiveDefaultSort = normalizeCatalogSort(options.defaultSort);
  if (values.sort && values.sort !== effectiveDefaultSort) params.set('sort', values.sort);
  if (values.limit && values.limit !== CATALOG_PAGE_SIZE_DEFAULT) params.set('limit', String(values.limit));
  if (values.minPrice != null) params.set('minPrice', String(values.minPrice));
  if (values.maxPrice != null) params.set('maxPrice', String(values.maxPrice));
  if (values.ageMax != null && values.ageMax >= 0) params.set('ageMax', String(values.ageMax));
  if (values.page && values.page > 1) params.set('page', String(values.page));

  const query = params.toString();
  const pathname = options.pathname || '/events';
  return query ? `${pathname}?${query}` : pathname;
}

/** Catalog `/events` href with header city when values have no explicit `city`. */
export function catalogHrefWithSelectedCity(
  cityValue: string | null | undefined,
  values: CatalogFilterValues = {},
): string {
  const city = values.city || (cityValue && cityValue !== 'all' ? cityValue : undefined);
  return buildCatalogHref({ ...values, city });
}

/**
 * Listing href for площадки / локации. Indexes 301 to `/places`; this helper
 * writes the destination directly so internal links skip the extra hop.
 * Pass destination slug when available - Cyrillic `?city=Пермь` soft-nav hangs catalog loading.
 */
export function venueCatalogHrefWithSelectedCity(
  path: '/venues' | '/locations',
  cityValue: string | null | undefined,
  explicitCity?: string | null,
): string {
  const city = explicitCity || (cityValue && cityValue !== 'all' ? cityValue : undefined);
  return placesSearchHref({
    city,
    family: path === '/locations' ? 'location' : 'institution',
  });
}

export function isPlacesSectionPath(pathname: string | null | undefined): boolean {
  const path = String(pathname || '').replace(/\/$/, '') || '/';
  return (
    path === '/places' ||
    path.startsWith('/places/') ||
    path === '/venues' ||
    path.startsWith('/venues/') ||
    path === '/locations' ||
    path.startsWith('/locations/')
  );
}

/** Unified Places search URL (mixed venues + locations). */
export function placesSearchHref(options: {
  city?: string | null;
  q?: string | null;
  page?: number | null;
  type?: string | null;
  /** Mixed hub filter: omit or `all` = both families. */
  family?: 'all' | 'institution' | 'location' | null;
}): string {
  const params = new URLSearchParams();
  const q = String(options.q || '').trim();
  const city = String(options.city || '').trim();
  const page = Number(options.page);
  const type = String(options.type || '').trim();
  const family = options.family;
  if (q) params.set('q', q);
  if (city && city !== 'all') params.set('city', city);
  // Family facets are addressable by path (/places/institution), not query.
  // next.config rewrites those onto this query internally, so links stay clean.
  if (type && type !== 'all') params.set('type', type);
  if (Number.isFinite(page) && page > 1) params.set('page', String(page));
  const query = params.toString();
  const isFamilyPath = family === 'institution' || family === 'location';
  const base = isFamilyPath ? `/places/${family}` : '/places';
  return query ? `${base}?${query}` : base;
}

/** Umbrella «Места» hub. Entity PDP stays `/venues/[slug]` and `/locations/[slug]`. */
export function placesHubHrefWithSelectedCity(
  cityValue: string | null | undefined,
  explicitCity?: string | null,
): string {
  return placesSearchHref({
    city: explicitCity || (cityValue && cityValue !== 'all' ? cityValue : undefined),
  });
}

/** Indexable city catalog with its own canonical URL and server-side pagination. */
export function cityPlacesCatalogHref(citySlug: string, page = 1): string {
  const publicCitySlug = canonicalCitySlug(citySlug);
  const path = process.env.NEXT_PUBLIC_CITY_URL_MODE === 'city-first'
    ? `/${encodeURIComponent(publicCitySlug)}/places`
    : `/places/c/${encodeURIComponent(publicCitySlug)}`;
  return page > 1 ? `${path}?page=${page}` : path;
}


/** Indexable city × place-type route in the city-first URL mode. */
export function cityPlaceTypeHref(citySlug: string, typeSlug: string): string {
  return process.env.NEXT_PUBLIC_CITY_URL_MODE === 'city-first'
    ? `/${encodeURIComponent(citySlug)}/${encodeURIComponent(typeSlug)}`
    : `/places?city=${encodeURIComponent(citySlug)}&type=${encodeURIComponent(typeSlug)}`;
}

export function mergeCatalogFilters(
  base: CatalogFilterValues,
  patch: Partial<CatalogFilterValues>,
  options?: { resetPage?: boolean },
): CatalogFilterValues {
  const next: CatalogFilterValues = { ...base, ...patch };
  if (options?.resetPage !== false) {
    delete next.page;
  }
  return catalogFiltersFromQuery(next);
}

export function clearCatalogFilterKey(
  base: CatalogFilterValues,
  key: keyof CatalogFilterValues,
): CatalogFilterValues {
  const next = { ...base };
  if (key === 'q') delete next.q;
  if (key === 'city') delete next.city;
  if (key === 'category') delete next.category;
  if (key === 'tag') delete next.tag;
  if (key === 'landing') delete next.landing;
  if (key === 'excludeLanding') delete next.excludeLanding;
  if (key === 'date') delete next.date;
  if (key === 'from') {
    delete next.from;
    delete next.to;
  }
  if (key === 'to') {
    delete next.from;
    delete next.to;
  }
  if (key === 'minPrice') {
    delete next.minPrice;
    // Free preset is min=0 & max=0 - clear both together.
    if (next.maxPrice === 0) delete next.maxPrice;
  }
  if (key === 'maxPrice') {
    delete next.maxPrice;
    if (next.minPrice === 0) delete next.minPrice;
  }
  if (key === 'ageMax') delete next.ageMax;
  if (key === 'sort') next.sort = 'time';
  delete next.page;
  return catalogFiltersFromQuery(next);
}

export function countAdvancedFilters(values: CatalogFilterValues): number {
  let count = 0;
  if (values.from || values.to) count += 1;
  if (values.minPrice != null || values.maxPrice != null) count += 1;
  if (values.ageMax != null && values.ageMax >= 0) count += 1;
  if (values.landing) count += 1;
  const excluded = normalizeExcludeLandingParam(values.excludeLanding);
  if (excluded.length) count += excluded.length;
  return count;
}
