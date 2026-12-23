import type { PublicCatalogListItemDto } from '@daibilet/contracts/public';

import { mergeWeekendCatalogRows, splitCatalogItemsByWeekend } from '@/lib/weekend-events';
import { resolveWeekendWindows, shiftIsoDay, type WeekendWindow, type WeekendWindows } from '@/lib/weekend-window';
import { getCachedCatalog } from '@/server/cached-catalog-data';
import { parseCatalogPageQuery } from '@/server/catalog-query';

/** Rows rendered per block; the block links to the catalog for the full range. */
export const WEEKEND_BLOCK_LIMIT = 30;
/** Catalog page size for the buffered window fetch (contract max is 200). */
export const WEEKEND_FETCH_LIMIT = 200;
/**
 * QA 2026-12-23 (PR-4): one buffered request of 200 rows was shared by both
 * windows, so a busy «эти выходные» (Moscow: 412 rows in the range) pushed the
 * following weekend out of the list entirely. Each window is fetched on its own
 * range now; the page cap only bounds a truly enormous window.
 */
export const WEEKEND_FETCH_MAX_PAGES = 3;

export type WeekendBlock = {
  window: WeekendWindow;
  items: PublicCatalogListItemDto[];
  /** Rows matched for the window before the display cap. */
  total: number;
  /** Catalog link with the concrete date range of the window. */
  href: string;
};

export type WeekendCollection = {
  windows: WeekendWindows;
  current: WeekendBlock;
  next: WeekendBlock;
  /**
   * False when at least one window catalog read failed: the blocks are then
   * partial and the SEO count is unknown (never a real zero).
   */
  complete: boolean;
};

export function weekendRangeHref(window: WeekendWindow): string {
  return `/events?from=${window.startDay}&to=${window.endDay}`;
}

/**
 * Buffered catalog read for one window: the API filters calendar days in the
 * server time zone, so the range is padded by a day on each side and the exact
 * membership is decided later in the city time zone.
 */
async function fetchWindowRows(
  input: {
    apiCitySlug?: string | null;
    window: WeekendWindow;
  },
  getCatalog: typeof getCachedCatalog,
): Promise<PublicCatalogListItemDto[]> {
  const rows: PublicCatalogListItemDto[] = [];
  const from = shiftIsoDay(input.window.startDay, -1);
  const to = shiftIsoDay(input.window.endDay, 1);
  for (let page = 1; page <= WEEKEND_FETCH_MAX_PAGES; page += 1) {
    const query = parseCatalogPageQuery({
      city: input.apiCitySlug || undefined,
      from,
      to,
      sort: 'time',
      limit: String(WEEKEND_FETCH_LIMIT),
      page: String(page),
    });
    const catalog = await getCatalog(query);
    const items = catalog?.items || [];
    rows.push(...items);
    const total = Number(catalog?.total ?? rows.length);
    if (!items.length || rows.length >= total) break;
  }
  return rows;
}

/**
 * Load the two weekend blocks for the «На выходных» landing.
 *
 * Each window gets its own buffered catalog request, the exact membership is
 * decided in the city time zone, and the block total is the number of events
 * actually matched for that window. A failed catalog read renders an empty block
 * instead of throwing: the route stays a valid page.
 */
export async function loadWeekendCollection(input: {
  apiCitySlug?: string | null;
  timeZone: string;
  now?: Date;
  /** Test seam: inject the cached catalog reader. */
  getCatalog?: typeof getCachedCatalog;
}): Promise<WeekendCollection> {
  const now = input.now || new Date();
  const windows = resolveWeekendWindows(now, input.timeZone);
  const getCatalog = input.getCatalog || getCachedCatalog;

  const fetched: PublicCatalogListItemDto[] = [];
  let complete = true;
  for (const window of [windows.current, windows.next]) {
    try {
      const rows = await fetchWindowRows({ apiCitySlug: input.apiCitySlug, window }, getCatalog);
      fetched.push(...rows);
    } catch (error) {
      complete = false;
      console.warn('[weekend-collection] catalog read failed:', error);
    }
  }

  // QA 2026-12-24: the same row id can come back from both padded ranges with
  // different slot previews — merge them instead of keeping the first row.
  const mergedRows = mergeWeekendCatalogRows(fetched);
  const split = splitCatalogItemsByWeekend(mergedRows, windows, now, {
    timeZone: input.timeZone,
  });
  const toBlock = (window: WeekendWindow, rows: PublicCatalogListItemDto[]): WeekendBlock => ({
    window,
    items: rows.slice(0, WEEKEND_BLOCK_LIMIT),
    total: rows.length,
    href: weekendRangeHref(window),
  });

  return {
    windows,
    current: toBlock(windows.current, split.current),
    next: toBlock(windows.next, split.next),
    complete,
  };
}

/**
 * Offer count for the «На выходных» SEO surfaces: the same number the landing
 * renders (both concrete windows), not the `date=weekend` preset that counts
 * every future Saturday/Sunday.
 *
 * QA 2026-12-24: a transient catalog failure used to look like a real zero and
 * flipped robots to noindex. An incomplete read throws instead, so the caller
 * can keep the previous (indexable) decision.
 */
export async function countWeekendOffers(input: {
  apiCitySlug?: string | null;
  timeZone: string;
  now?: Date;
  getCatalog?: typeof getCachedCatalog;
}): Promise<number> {
  const collection = await loadWeekendCollection(input);
  if (!collection.complete) {
    throw new Error('weekend-catalog-incomplete');
  }
  return collection.current.total + collection.next.total;
}
