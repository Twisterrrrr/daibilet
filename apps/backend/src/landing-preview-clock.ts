import { BoundedIntlDateTimeFormatCache } from './intl-date-time-format-cache.js';
import { parseSessionStartsAt } from './public-datetime.js';

const scheduleFormatters = new BoundedIntlDateTimeFormatCache(32);

export function matchesCachedLandingScheduleDay(
  startsAt: string | null | undefined,
  from?: string,
  to?: string,
  timeZone = 'Europe/Moscow',
): boolean {
  if (!from && !to) return true;
  if (!startsAt) return false;
  const date = parseSessionStartsAt(startsAt);
  if (!Number.isFinite(date.getTime())) return false;
  const [year, month, day] = scheduleFormatters.get('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date).split('-').map(Number);
  const key = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return (!from || key >= from) && (!to || key <= to);
}

export function cachedLandingScheduleTimeBucket(
  value: unknown, timeZone = 'Europe/Moscow',
): 'morning' | 'day' | 'evening' | 'night' {
  const date = parseSessionStartsAt(value);
  if (!Number.isFinite(date.getTime())) return 'night';
  const part = scheduleFormatters.get('en-GB', {
    timeZone, hour: 'numeric', hour12: false,
  }).formatToParts(date).find((part) => part.type === 'hour');
  const hour = Number(part?.value);
  if (hour >= 6 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'day';
  if (hour >= 17 && hour < 23) return 'evening';
  return 'night';
}
