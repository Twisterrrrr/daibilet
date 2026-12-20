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
export const NEW_YEAR_SCHEDULE_LEAN_ENCODING = 'lean-v1' as const;
export type NewYearScheduleGeneration = NewYearScheduleWindow & {
  generation: string; groups: number; encoding?: typeof NEW_YEAR_SCHEDULE_LEAN_ENCODING;
};
export type NewYearScheduleFragment = { index: number; count: number };

export type NewYearScheduleLeanPiece = {
  id: string;
  metadataDigest: string;
  scheduleFragment?: NewYearScheduleFragment;
  startsAt: string | null;
  dateLabel: string;
  timeLabel: string;
  timeBucket: string;
  timeZone: string;
  sessionCount?: number;
  purchaseUrls: string[];
  upcomingSlots: Array<{
    id?: string; eventId?: string; startsAt: string | null; dateLabel: string; timeLabel: string;
    vacant: number | null; purchaseRef: number | null;
  }>;
};
const NEW_YEAR_SCHEDULE_MUTABLE_KEYS = new Set([
  'startsAt', 'dateLabel', 'timeLabel', 'timeBucket', 'timeZone', 'upcomingSlots',
  'purchaseUrl', 'widgetUrl', 'deeplinkUrl', 'sessionCount', 'scheduleFragment',
]);

/** Canonical immutable fields shared by the normal compact catalog and selected-date projection. */
export function canonicalNewYearScheduleMetadata(row: object): string {
  return JSON.stringify(
    Object.fromEntries(Object.entries(row).filter(([key]) => !NEW_YEAR_SCHEDULE_MUTABLE_KEYS.has(key))),
    (_key: string, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value,
  );
}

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
