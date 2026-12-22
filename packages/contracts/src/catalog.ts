/** Public catalog page sizes (SSR default + UI selector). */
export const CATALOG_PAGE_SIZES = [50, 100, 200] as const;

export type CatalogPageSize = (typeof CATALOG_PAGE_SIZES)[number];

export const CATALOG_PAGE_SIZE_DEFAULT: CatalogPageSize = 50;

export const CATALOG_PAGE_SIZE_MAX: CatalogPageSize = 200;

export function isCatalogPageSize(value: number): value is CatalogPageSize {
  return (CATALOG_PAGE_SIZES as readonly number[]).includes(value);
}

/** Versioned opt-in for the count label in Advanced Filters, not a generic search/count API. */
export const CATALOG_FILTER_PREVIEW_COUNT_PARAM = 'filterCount';
export const CATALOG_FILTER_PREVIEW_COUNT_VERSION = '1';
const filterPreviewTextFields = new Set(['city', 'category', 'q', 'landing']);
const filterPreviewSorts = new Set(['time', 'price', 'price_asc', 'price_desc', 'popular', 'random', 'departing_soon']);
const filterPreviewDatePresets = new Set(['today', 'tomorrow', 'weekend', 'evening', 'all']);

function boundedFilterPreviewDate(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
    ? date.getTime()
    : null;
}

/** Both clients use the same eligibility rule. Pass params without the opt-in marker. */
export function supportsCatalogFilterPreviewCount(params: URLSearchParams): boolean {
  if (params.get('limit') !== '1') return false;
  for (const [key, value] of params) {
    if (params.getAll(key).length !== 1) return false;
    if (key === 'limit') continue;
    if (filterPreviewTextFields.has(key)) {
      if (!value.trim() || value.length > 120) return false;
    } else if (key === 'excludeLanding') {
      const excluded = value.split(',');
      if (excluded.length > 16 || excluded.some((slug) => !/^[a-z0-9-]{1,64}$/.test(slug))) return false;
    } else if (key === 'sort') {
      if (!filterPreviewSorts.has(value)) return false;
    } else if (key === 'date') {
      if (!filterPreviewDatePresets.has(value)) return false;
    } else if (key === 'ageMax') {
      if (!/^\d{1,2}$/.test(value)) return false;
    } else if (key === 'minPrice' || key === 'maxPrice') {
      if (!/^\d{1,8}$/.test(value)) return false;
    } else if (key !== 'from' && key !== 'to') {
      return false;
    }
  }
  const from = params.get('from');
  const to = params.get('to');
  if (from === null && to === null) return true;
  if (!from || !to || params.has('date')) return false;
  // A national unfiltered date range already fans out across every physical group.
  // Leave it on the old compatibility path rather than advertise a bounded preview.
  if (![...filterPreviewTextFields].some((key) => {
    const value = params.get(key)?.trim();
    return value && value.toLowerCase() !== 'all';
  })) return false;
  const start = boundedFilterPreviewDate(from);
  const end = boundedFilterPreviewDate(to);
  return start !== null && end !== null && start <= end && end - start < 366 * 86_400_000;
}
