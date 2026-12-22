import type { SeasonalDateRange } from '@daibilet/contracts/seasonal-landing-window';
import type { PublicSessionDto } from './types/public.js';
import { findCatalogGroupsWithDateRangeSlots, isOpenDateCatalogSession, type CatalogDateRangeSlot } from './public-catalog-date-filter.js';
import { resolveCityTimeZone } from './city-timezone.js';
import { PublicCatalogUnavailableError } from './public-catalog-unavailable.js';
import { formatDate, formatTime, normalizeStartsAt, timeBucket } from './public-datetime.js';

type PhysicalSlot = CatalogDateRangeSlot & { priceFromRub?: number | null; ticketsVacant?: number | null };

export async function selectSeasonalLandingPhysicalCards(
  candidates: PublicSessionDto[],
  range: SeasonalDateRange,
  load: (eventIds: string[]) => Promise<PhysicalSlot[]>,
): Promise<PublicSessionDto[]> {
  // Open-date offers do not have physical holiday inventory. #133 explicit-day handling is separate.
  const dated = candidates.filter((session) => !isOpenDateCatalogSession(session));
  if (dated.some((session) => (session.groupedEventsCount ?? 1) > new Set([session.id, ...(session.groupEventIds ?? [])]).size)) {
    // Do not silently report empty when a legacy snapshot lacks group membership.
    throw new PublicCatalogUnavailableError();
  }
  const lookup = await findCatalogGroupsWithDateRangeSlots(dated.map((session) => ({
    id: session.id,
    ...(session.groupEventIds ? { groupEventIds: session.groupEventIds } : {}),
    timeZone: session.timeZone || resolveCityTimeZone(session.city, session.destination),
  })), range, load);
  return dated.flatMap((session) => {
    const tz = session.timeZone || resolveCityTimeZone(session.city, session.destination);
    const seen = new Set<string>();
    const rows = ((lookup.get(session.id) || []) as PhysicalSlot[]).filter((row) => {
      if (!row.id || seen.has(row.id) || row.ticketsVacant === 0) return false;
      seen.add(row.id);
      return Boolean(normalizeStartsAt(row.startsAt));
    });
    const first = rows[0];
    if (!first) return [];
    const prices = rows.flatMap((row) => typeof row.priceFromRub === 'number' && row.priceFromRub >= 100 ? [row.priceFromRub] : []);
    const foreignPrimary = first.eventId !== session.id;
    const startsAt = normalizeStartsAt(first.startsAt)!;
    return [{
      ...session,
      startsAt,
      timeZone: tz,
      dateLabel: formatDate(startsAt, tz),
      timeLabel: formatTime(startsAt, tz),
      timeBucket: timeBucket(startsAt, tz),
      sessionCount: rows.length,
      priceFrom: prices.length ? Math.min(...prices) : foreignPrimary ? null : (session.priceFrom ?? null),
      priceTo: prices.length ? Math.max(...prices) : foreignPrimary ? null : (session.priceTo ?? null),
      vacant: first.ticketsVacant ?? null,
      // Keep the stable catalog/EventPage navigation. Never relabel the representative's
      // direct supplier button as a slot for another physical event.
      ...(foreignPrimary ? { purchaseUrl: null, widgetUrl: null, deeplinkUrl: null } : {}),
      upcomingSlots: rows.slice(0, 4).map((row) => {
        const instant = normalizeStartsAt(row.startsAt)!;
        const exactPrevious = session.upcomingSlots?.find((slot) => slot.id === row.id && slot.eventId === row.eventId);
        return {
          id: row.id!,
          eventId: row.eventId,
          startsAt: instant,
          endsAt: normalizeStartsAt(row.endsAt),
          dateLabel: formatDate(instant, tz),
          timeLabel: formatTime(instant, tz),
          timeBucket: timeBucket(instant, tz),
          timeZone: tz,
          purchaseUrl: exactPrevious?.purchaseUrl ?? null,
          vacant: row.ticketsVacant ?? null,
          sourceStatus: row.sourceStatus ?? null,
        };
      }),
    }];
  });
}