import type { PublicSessionDto } from './types/public.js';
import { diffLocalDays, getLocalDateParts, isLocalWeekend } from './city-timezone.js';
import { parseSessionStartsAt } from './public-datetime.js';

export function startOfLocalDay(date: Date, timeZone = 'Europe/Moscow'): string | null {
  const parts = getLocalDateParts(date, timeZone);
  if (!parts) return null;
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

export function isOpenDateCatalogSession(session: { kind?: string | null | undefined; sourceStatus?: string | null | undefined }): boolean {
  return (
    String(session.kind || '').toUpperCase() === 'OPEN_DATE' ||
    String(session.sourceStatus || '').toLowerCase() === 'open_date'
  );
}

/** Calendar-day match for ISO `from` / `to` (YYYY-MM-DD), inclusive. */
export function matchesCatalogDayRange(
  startsAt: string | null | undefined,
  from?: string,
  to?: string,
  timeZone = 'Europe/Moscow',
): boolean {
  const fromDay = from || null;
  const toDay = to || null;
  if (!fromDay && !toDay) return true;
  if (!startsAt) return false;

  const timestamp = parseSessionStartsAt(startsAt).getTime();
  if (!Number.isFinite(timestamp)) return false;
  const eventDay = startOfLocalDay(new Date(timestamp), timeZone);
  if (!eventDay) return false;
  if (fromDay && eventDay < fromDay) return false;
  if (toDay && eventDay > toDay) return false;
  return true;
}

export function matchesCatalogPresetDate(
  session: { startsAt: string; timeBucket: PublicSessionDto['timeBucket']; kind?: string | null | undefined; sourceStatus?: string | null | undefined; timeZone?: string | null | undefined },
  dateFilter: string,
): boolean {
  if (dateFilter === 'all') return true;
  if (isOpenDateCatalogSession(session)) {
    return dateFilter === 'today' || dateFilter === 'tomorrow' || dateFilter === 'weekend';
  }
  const startsAt = parseSessionStartsAt(session.startsAt);
  if (!Number.isFinite(startsAt.getTime())) return false;
  const timeZone = session.timeZone || 'Europe/Moscow';
  const daysFromToday = diffLocalDays(startsAt, new Date(), timeZone);

  if (dateFilter === 'today') return daysFromToday === 0;
  if (dateFilter === 'tomorrow') return daysFromToday === 1;
  if (dateFilter === 'weekend') return isLocalWeekend(startsAt, timeZone);
  if (dateFilter === 'evening') return session.timeBucket === 'evening' || session.timeBucket === 'night';
  return true;
}

type CatalogDateComparableSession = {
  startsAt: string;
  timeBucket: PublicSessionDto['timeBucket'];
  kind?: string | null | undefined;
  sourceStatus?: string | null | undefined;
  timeZone?: string | null | undefined;
  upcomingSlots?: Array<{ startsAt: string }> | undefined;
};

function catalogSessionStartCandidates(session: Pick<CatalogDateComparableSession, 'startsAt' | 'upcomingSlots'>): string[] {
  const out = new Set<string>();
  if (session.startsAt) out.add(session.startsAt);
  for (const slot of session.upcomingSlots || []) {
    if (slot.startsAt) out.add(slot.startsAt);
  }
  return [...out];
}

/** Any grouped slot may satisfy the preset date chip. */
export function sessionMatchesCatalogPresetDate(session: CatalogDateComparableSession, dateFilter: string): boolean {
  if (dateFilter === 'all') return true;
  if (isOpenDateCatalogSession(session)) {
    return dateFilter === 'today' || dateFilter === 'tomorrow' || dateFilter === 'weekend';
  }
  return catalogSessionStartCandidates(session).some((startsAt) =>
    matchesCatalogPresetDate({ ...session, startsAt }, dateFilter),
  );
}

/**
 * Explicit calendar day (`from`/`to` from date rail).
 * Open-date rows are excluded — they have no concrete day.
 */
export function sessionMatchesCatalogDayRange(
  session: Pick<CatalogDateComparableSession, 'startsAt' | 'kind' | 'sourceStatus' | 'timeZone' | 'upcomingSlots'>,
  from?: string,
  to?: string,
): boolean {
  if (!from && !to) return true;
  if (isOpenDateCatalogSession(session)) return false;
  return catalogSessionStartCandidates(session).some((startsAt) =>
    matchesCatalogDayRange(startsAt, from, to, session.timeZone || 'Europe/Moscow'),
  );
}

export interface CatalogDateRangeGroup {
  id: string;
  groupEventIds?: string[];
  timeZone?: string | null;
}

export interface CatalogDateRangeSlot {
  eventId: string;
  startsAt: string | Date;
  id?: string;
  endsAt?: string | Date | null;
  sourceStatus?: string | null;
}

/** Apply city-local day semantics to repository-provided full-schedule matches. */
export async function findCatalogGroupsWithDateRangeSlots(
  groups: CatalogDateRangeGroup[],
  range: { from?: string | null; to?: string | null },
  loadSlots: (eventIds: string[]) => Promise<CatalogDateRangeSlot[]>,
): Promise<Map<string, CatalogDateRangeSlot[]>> {
  const from = range.from || undefined;
  const to = range.to || undefined;
  if (!from && !to) return new Map();

  const eventToGroups = new Map<string, CatalogDateRangeGroup[]>();
  for (const group of groups) {
    for (const eventId of new Set([...(group.groupEventIds || []), group.id])) {
      const values = eventToGroups.get(eventId) || [];
      values.push(group);
      eventToGroups.set(eventId, values);
    }
  }
  if (!eventToGroups.size) return new Map();

  const slots = await loadSlots([...eventToGroups.keys()]);
  const result = new Map<string, CatalogDateRangeSlot[]>();
  for (const slot of slots) {
    const startsAt = slot.startsAt instanceof Date ? slot.startsAt.toISOString() : slot.startsAt;
    for (const group of eventToGroups.get(slot.eventId) || []) {
      if (!matchesCatalogDayRange(startsAt, from, to, group.timeZone || 'Europe/Moscow')) continue;
      const groupSlots = result.get(group.id) || [];
      groupSlots.push(slot);
      result.set(group.id, groupSlots);
    }
  }
  return result;
}
