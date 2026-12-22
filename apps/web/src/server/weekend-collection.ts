import type { PublicCatalogListItemDto } from '@daibilet/contracts/public';

import { splitCatalogItemsByWeekend } from '@/lib/weekend-events';
import { resolveWeekendWindows, shiftIsoDay, type WeekendWindow, type WeekendWindows } from '@/lib/weekend-window';
import { getCachedCatalog } from '@/server/cached-catalog-data';
import { parseCatalogPageQuery } from '@/server/catalog-query';

/** Rows rendered per block; the block links to the catalog for the full range. */
export const WEEKEND_BLOCK_LIMIT = 30;
/** Catalog page size for the buffered window fetch (contract max is 200). */
export const WEEKEND_FETCH_LIMIT = 200;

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
};

export function weekendRangeHref(window: WeekendWindow): string {
  return `/events?from=${window.startDay}&to=${window.endDay}`;
}

/**
 * Load the two weekend blocks for the «На выходных» landing.
 *
 * One buffered catalog request covers both windows (the API filters days in the
 * server time zone, so the request is padded by a day on each side) and the
 * exact membership is decided in the city time zone. A failed catalog read
 * renders empty blocks instead of throwing: the route stays a valid page.
 */
export async function loadWeekendCollection(input: {
  apiCitySlug?: string | null;
  timeZone: string;
  now?: Date;
}): Promise<WeekendCollection> {
  const now = input.now || new Date();
  const windows = resolveWeekendWindows(now, input.timeZone);

  let items: PublicCatalogListItemDto[] = [];
  try {
    const query = parseCatalogPageQuery({
      city: input.apiCitySlug || undefined,
      from: shiftIsoDay(windows.current.startDay, -1),
      to: shiftIsoDay(windows.next.endDay, 1),
      sort: 'time',
      limit: String(WEEKEND_FETCH_LIMIT),
    });
    const catalog = await getCachedCatalog(query);
    items = catalog?.items || [];
  } catch (error) {
    console.warn('[weekend-collection] catalog read failed:', error);
  }

  const split = splitCatalogItemsByWeekend(items, windows, now);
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
  };
}
