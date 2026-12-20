/** Public catalog page sizes (SSR default + UI selector). */
export const CATALOG_PAGE_SIZES = [50, 100, 200] as const;

export type CatalogPageSize = (typeof CATALOG_PAGE_SIZES)[number];

export const CATALOG_PAGE_SIZE_DEFAULT: CatalogPageSize = 50;

export const CATALOG_PAGE_SIZE_MAX: CatalogPageSize = 200;

export function isCatalogPageSize(value: number): value is CatalogPageSize {
  return (CATALOG_PAGE_SIZES as readonly number[]).includes(value);
}

/** The only opted-in schedule projection supported by the New Year preview. */
export const NEW_YEAR_SCHEDULE_FIRST_DAY = '2026-12-01';
export const NEW_YEAR_SCHEDULE_LAST_DAY = '2027-01-14';
export const NEW_YEAR_SCHEDULE_SLOT_CAP = 96;

export type NewYearScheduleWindow = { from: string; to: string };
export type NewYearScheduleGeneration = NewYearScheduleWindow & { generation: string; groups: number };
export type NewYearScheduleFragment = { index: number; count: number };

export function splitNewYearScheduleSlots<T>(slots: readonly T[]): T[][] {
  const fragments: T[][] = [];
  for (let i = 0; i < slots.length; i += NEW_YEAR_SCHEDULE_SLOT_CAP) {
    fragments.push(slots.slice(i, i + NEW_YEAR_SCHEDULE_SLOT_CAP));
  }
  return fragments.length ? fragments : [[]];
}

export function isNewYearScheduleGeneration(value?: string): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export function isNewYearScheduleDay(value?: string): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      value < NEW_YEAR_SCHEDULE_FIRST_DAY || value > NEW_YEAR_SCHEDULE_LAST_DAY) return false;
  const t = new Date(value + 'T00:00:00Z');
  return Number.isFinite(t.getTime()) && t.toISOString().slice(0, 10) === value;
}

export function resolveNewYearScheduleWindow(filters: {
  date?: string | undefined; dateFrom?: string | undefined; dateTo?: string | undefined;
}): NewYearScheduleWindow | null {
  if (filters.dateFrom || filters.dateTo) {
    const from = filters.dateFrom || NEW_YEAR_SCHEDULE_FIRST_DAY;
    const to = filters.dateTo || NEW_YEAR_SCHEDULE_LAST_DAY;
    return isNewYearScheduleDay(from) && isNewYearScheduleDay(to) && from <= to ? { from, to } : null;
  }
  return isNewYearScheduleDay(filters.date) ? { from: filters.date, to: filters.date } : null;
}
