import { SITE_TIME_ZONE } from '@/lib/datetime';

/**
 * Weekend windows for the «На выходных» intent landing.
 *
 * The catalog `date=weekend` preset means "any future Saturday or Sunday"
 * (`public-catalog-date-filter.ts`), so it cannot answer "what is on this
 * weekend". These helpers compute two concrete windows in the city's own
 * calendar:
 *
 *  - `current`: the coming Saturday + Sunday. On Saturday that is today and
 *    tomorrow; on Sunday only the remaining day (today).
 *  - `next`: the following Saturday + Sunday.
 *
 * Everything is calendar arithmetic on civil dates, so a month/December
 * boundary or a leap year never depends on string dates or server time zone.
 */

export type WeekendWindowKey = 'current' | 'next';

export type WeekendWindow = {
  key: WeekendWindowKey;
  /** Inclusive first and last local calendar day, ISO `YYYY-MM-DD`. */
  startDay: string;
  endDay: string;
  /** Russian label without the year: «26-27 декабря», «27 декабря». */
  label: string;
  /** Same range, with the year when it differs from the reference year. */
  titleLabel: string;
};

export type WeekendWindows = {
  current: WeekendWindow;
  next: WeekendWindow;
  /** Local calendar day of `now` in the resolved time zone. */
  today: string;
  timeZone: string;
};

export type CivilDate = { year: number; month: number; day: number };

const DAY_MS = 24 * 60 * 60 * 1000;

function civilFromDate(date: Date, timeZone: string): CivilDate {
  const [year, month, day] = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(date)
    .split('-')
    .map(Number);
  return { year, month, day };
}

function civilToUtcDate(civil: CivilDate): Date {
  return new Date(Date.UTC(civil.year, civil.month - 1, civil.day));
}

function civilFromUtcDate(date: Date): CivilDate {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

export function addCivilDays(civil: CivilDate, days: number): CivilDate {
  return civilFromUtcDate(new Date(civilToUtcDate(civil).getTime() + days * DAY_MS));
}

export function isoCivilDay(civil: CivilDate): string {
  const month = String(civil.month).padStart(2, '0');
  const day = String(civil.day).padStart(2, '0');
  return `${civil.year}-${month}-${day}`;
}

export function shiftIsoDay(isoDay: string, days: number): string {
  const [year, month, day] = isoDay.split('-').map(Number);
  return isoCivilDay(addCivilDays({ year, month, day }, days));
}

/** 0 = Sunday … 6 = Saturday for a civil date. */
function weekdayOf(civil: CivilDate): number {
  return civilToUtcDate(civil).getUTCDay();
}

function formatDayMonth(civil: CivilDate, withYear: boolean): string {
  const formatted = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(civilToUtcDate(civil));
  return withYear ? `${formatted} ${civil.year}` : formatted;
}

function sameMonth(a: CivilDate, b: CivilDate): boolean {
  return a.year === b.year && a.month === b.month;
}

function formatRangeLabel(start: CivilDate, end: CivilDate, referenceYear: number): { label: string; titleLabel: string } {
  const withYear = start.year !== referenceYear || end.year !== referenceYear;
  if (start.year === end.year && start.month === end.month && start.day === end.day) {
    return { label: formatDayMonth(start, false), titleLabel: formatDayMonth(start, withYear) };
  }
  if (sameMonth(start, end)) {
    const startDay = String(start.day);
    return {
      label: `${startDay}-${formatDayMonth(end, false)}`,
      titleLabel: `${startDay}-${formatDayMonth(end, withYear)}`,
    };
  }
  return {
    label: `${formatDayMonth(start, false)} - ${formatDayMonth(end, false)}`,
    titleLabel: `${formatDayMonth(start, withYear)} - ${formatDayMonth(end, withYear)}`,
  };
}

function toWindow(
  key: WeekendWindowKey,
  start: CivilDate,
  end: CivilDate,
  referenceYear: number,
): WeekendWindow {
  const { label, titleLabel } = formatRangeLabel(start, end, referenceYear);
  return {
    key,
    startDay: isoCivilDay(start),
    endDay: isoCivilDay(end),
    label,
    titleLabel,
  };
}

export function resolveWeekendWindows(
  now: Date = new Date(),
  timeZone: string = SITE_TIME_ZONE,
): WeekendWindows {
  const today = civilFromDate(now, timeZone);
  const weekday = weekdayOf(today);

  // Nearest Saturday: Sunday is already inside the current weekend, so its
  // Saturday is yesterday; Saturday itself is today; Mon–Fri look forward.
  const saturday = weekday === 0 ? addCivilDays(today, -1) : weekday === 6 ? today : addCivilDays(today, 6 - weekday);
  const sunday = addCivilDays(saturday, 1);

  // On Sunday only the remaining part of the current weekend is shown.
  const currentStart = weekday === 0 ? today : saturday;
  const nextSaturday = addCivilDays(saturday, 7);
  const nextSunday = addCivilDays(saturday, 8);

  return {
    current: toWindow('current', currentStart, sunday, today.year),
    next: toWindow('next', nextSaturday, nextSunday, today.year),
    today: isoCivilDay(today),
    timeZone,
  };
}
