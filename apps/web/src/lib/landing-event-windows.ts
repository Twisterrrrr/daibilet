import { resolvePhysicalSeasonalDateRange, type PhysicalSeasonalLanding } from '@daibilet/contracts/seasonal-landing-window';
import { canonicalLandingSlug } from '@/lib/landing-constants';
import { SITE_TIME_ZONE } from '@/lib/datetime';

export type LandingEventWindow = {
  /** Inclusive start (local calendar day). */
  start: Date;
  /** Inclusive end (local calendar day). */
  end: Date;
  /** Short label for UI chips / filters, e.g. «4-6 сентября». */
  label: string;
  /**
   * SEO/H1 date phrase when the holiday has a peak day inside a multi-day window.
   * Filters keep `label`; titles prefer this (e.g. City Day → «5 сентября»).
   */
  titleLabel?: string;
  /** True when the window is a single calendar day. */
  singleDay: boolean;
};

type MonthDay = { month: number; day: number };

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function atLocalDay(year: number, monthIndex: number, day: number): Date {
  return new Date(year, monthIndex, day);
}

function formatRuDayMonth(date: Date, timeZone = SITE_TIME_ZONE): string {
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    timeZone,
  }).format(date);
}

function formatRuRangeLabel(start: Date, end: Date, timeZone = SITE_TIME_ZONE): string {
  if (startOfLocalDay(start).getTime() === startOfLocalDay(end).getTime()) {
    return formatRuDayMonth(start, timeZone);
  }
  const sameMonth =
    start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear();
  if (sameMonth) {
    const dayStart = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', timeZone }).format(start);
    const dayEnd = formatRuDayMonth(end, timeZone);
    return `${dayStart}-${dayEnd}`;
  }
  return `${formatRuDayMonth(start, timeZone)} - ${formatRuDayMonth(end, timeZone)}`;
}

function rangeLocalDate(isoDay: string): Date {
  const [year, month, day] = isoDay.split('-').map(Number);
  return atLocalDay(year!, month! - 1, day!);
}

function asHolidayWindow(slug: PhysicalSeasonalLanding, reference: Date): LandingEventWindow {
  const range = resolvePhysicalSeasonalDateRange(slug, reference);
  const start = rangeLocalDate(range.from);
  const end = rangeLocalDate(range.to);
  return {
    start,
    end,
    label: formatRuRangeLabel(start, end),
    ...(range.peak ? { titleLabel: formatRuDayMonth(rangeLocalDate(range.peak)) } : {}),
    singleDay: range.from === range.to,
  };
}

/** First Saturday of September, keeping the current Friday–Sunday cycle through Sunday. */
export function resolveMoscowCityDaySaturday(from = new Date()): Date {
  return rangeLocalDate(resolvePhysicalSeasonalDateRange('moscow-city-day', from).peak!);
}

/**
 * Cross-year New Year window: 24 Dec – 14 Jan.
 * If `from` is after 14 Jan, returns next season (Dec this year → Jan next).
 */
export function resolveNewYearEventWindow(from = new Date()): LandingEventWindow {
  const y = from.getFullYear();
  const m = from.getMonth();
  const d = from.getDate();
  // Jan 1–14 → window started previous Dec 24
  if (m === 0 && d <= 14) {
    const start = atLocalDay(y - 1, 11, 24);
    const end = atLocalDay(y, 0, 14);
    return {
      start,
      end,
      label: formatRuRangeLabel(start, end),
      singleDay: false,
    };
  }
  // Before Dec 24 → upcoming season this year
  const start = atLocalDay(y, 11, 24);
  const end = atLocalDay(y + 1, 0, 14);
  // After Jan 14 and before Dec 24: still point at upcoming Dec–Jan
  if (m < 11 || (m === 11 && d < 24)) {
    return {
      start,
      end,
      label: formatRuRangeLabel(start, end),
      singleDay: false,
    };
  }
  // Dec 24–31
  return {
    start,
    end,
    label: formatRuRangeLabel(start, end),
    singleDay: false,
  };
}

export function resolveSaluteMay9Window(from = new Date()): LandingEventWindow {
  return asHolidayWindow('salute-9-may', from);
}

/** Valentine: 14 Feb ± 5 days → 9–19 Feb. */
export function resolveValentineWindow(from = new Date()): LandingEventWindow {
  const y = from.getFullYear();
  const thisStart = atLocalDay(y, 1, 9);
  const thisEnd = atLocalDay(y, 1, 19);
  const today = startOfLocalDay(from).getTime();
  if (today <= thisEnd.getTime()) {
    return {
      start: thisStart,
      end: thisEnd,
      label: formatRuRangeLabel(thisStart, thisEnd),
      singleDay: false,
    };
  }
  const start = atLocalDay(y + 1, 1, 9);
  const end = atLocalDay(y + 1, 1, 19);
  return {
    start,
    end,
    label: formatRuRangeLabel(start, end),
    singleDay: false,
  };
}

/** Calendar window used by both the public API's holiday schedule and the page. */
export function resolveMoscowCityDayWindow(from = new Date()): LandingEventWindow {
  return asHolidayWindow('moscow-city-day', from);
}

export function resolveGraduationWindow(from = new Date()): LandingEventWindow {
  return { ...asHolidayWindow('graduation', from), label: 'июнь' };
}

export function resolveWomensDayWindow(from = new Date()): LandingEventWindow {
  return asHolidayWindow('international-womens-day', from);
}

export function resolveMaslenitsaWindow(from = new Date()): LandingEventWindow {
  return asHolidayWindow('maslenitsa', from);
}

function slugKey(slug: string): string {
  return canonicalLandingSlug(slug);
}

/**
 * Calendar window for holiday/seasonal landings.
 * Returns null for evergreen category landings (no date binding).
 */
export function resolveLandingEventWindow(
  landingSlug: string,
  from = new Date(),
): LandingEventWindow | null {
  const key = slugKey(landingSlug);
  if (key === 'salute-9-may' || key.includes('salute') || key.includes('9-may') || key.includes('9-maya')) {
    return resolveSaluteMay9Window(from);
  }
  if (key === 'new-year' || key.includes('new-year') || key.includes('novyj-god')) {
    return resolveNewYearEventWindow(from);
  }
  if (
    key === 'moscow-city-day' ||
    key.includes('city-day') ||
    key.includes('den-goroda')
  ) {
    return resolveMoscowCityDayWindow(from);
  }
  if (
    key.includes('valentine') ||
    key.includes('valentines') ||
    key.includes('vlyublen') ||
    key.includes('14-feb') ||
    key.includes('den-vlyublennyh')
  ) {
    return resolveValentineWindow(from);
  }
  if (key.includes('graduation') || key.includes('vypusknoy') || key.includes('vypusk')) {
    return resolveGraduationWindow(from);
  }
  if (key.includes('womens-day') || key.includes('8-marta') || key.includes('international-womens')) {
    return resolveWomensDayWindow(from);
  }
  if (key.includes('maslenitsa') || key.includes('maslenica')) {
    return resolveMaslenitsaWindow(from);
  }
  return null;
}

export function isDateInsideLandingWindow(
  date: Date,
  window: LandingEventWindow,
): boolean {
  const t = startOfLocalDay(date).getTime();
  return t >= startOfLocalDay(window.start).getTime() && t <= startOfLocalDay(window.end).getTime();
}

export function isSessionInsideLandingWindow(
  startsAt: string | Date | null | undefined,
  window: LandingEventWindow | null,
  timeZone: string = SITE_TIME_ZONE,
): boolean {
  if (!window) return true;
  if (startsAt == null || startsAt === '') return false;
  const raw = typeof startsAt === 'string' ? startsAt : startsAt.toISOString();
  // Interpret session instant in site TZ calendar day
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(raw));
  const y = Number(parts.find((p) => p.type === 'year')?.value);
  const m = Number(parts.find((p) => p.type === 'month')?.value);
  const d = Number(parts.find((p) => p.type === 'day')?.value);
  if (!y || !m || !d) return false;
  return isDateInsideLandingWindow(new Date(y, m - 1, d), window);
}

/** SEO/UI date phrase: use window label when today is outside the holiday window. */
export function resolveLandingTitleDateShort(
  landingSlug: string,
  referenceDate: Date = new Date(),
  timeZone: string = SITE_TIME_ZONE,
): { short: string; useTodayWord: boolean; window: LandingEventWindow | null } {
  const window = resolveLandingEventWindow(landingSlug, referenceDate);
  if (!window) {
    const short = new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric',
      month: 'long',
      timeZone,
    }).format(referenceDate);
    return { short, useTodayWord: true, window: null };
  }
  // Peak-day title (City Day Saturday) - keep Fri–Sun range only in filters.
  if (window.titleLabel) {
    return {
      short: window.titleLabel,
      useTodayWord: false,
      window,
    };
  }
  if (isDateInsideLandingWindow(referenceDate, window)) {
    return {
      short: formatRuDayMonth(referenceDate, timeZone),
      useTodayWord: true,
      window,
    };
  }
  return {
    short: window.label,
    useTodayWord: false,
    window,
  };
}

/** Enumerate local calendar days in the window (cap for UI chips). */
export function listLandingWindowDays(
  window: LandingEventWindow,
  maxDays = 31,
): Date[] {
  const days: Date[] = [];
  let cursor = startOfLocalDay(window.start);
  const end = startOfLocalDay(window.end).getTime();
  while (cursor.getTime() <= end && days.length < maxDays) {
    days.push(new Date(cursor));
    cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + 1);
  }
  return days;
}

/** @internal helper for tests / future month-day configs */
export function monthDay(month: number, day: number): MonthDay {
  return { month, day };
}
