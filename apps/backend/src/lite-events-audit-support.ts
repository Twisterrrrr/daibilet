/**
 * DAIBILET Lite (Events read path): audit support helpers.
 *
 * Used by the HTTP audit harness and the parity/lifecycle tests only, never by
 * the server entry. The snapshot loader reads a frozen R2 catalog snapshot
 * (`public-catalog-dto.json`) and the hydration double reproduces the *shape*
 * of `hydrateCatalogUpcomingSlots` without Prisma, so the R2 control arm keeps
 * the production order of operations: filter on the snapshot, hydrate the
 * filtered rows, then rank.
 */
import fs from 'node:fs';
import { LIST_SLOT_PREVIEW_LIMIT } from './public-catalog-list-item.js';
import { getLocalDateParts, wallClockInTimeZoneToUtc } from './city-timezone.js';
import { formatDate, formatTime, normalizeStartsAt, timeBucket } from './public-datetime.js';
import type { PublicSessionDto } from './types/public.js';

/** Same card target `hydrateCatalogUpcomingSlots` uses for list/card limits. */
const CARD_SLOT_TARGET = 5;

export interface AuditSnapshot {
  version: number | null;
  builtAt: number | null;
  sessions: PublicSessionDto[];
}

export function loadAuditSnapshot(file: string): PublicSessionDto[] {
  return readAuditSnapshot(file).sessions;
}

export function readAuditSnapshot(file: string): AuditSnapshot {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    version?: number;
    builtAt?: number;
    sessions?: PublicSessionDto[];
  };
  return {
    version: typeof raw.version === 'number' ? raw.version : null,
    builtAt: typeof raw.builtAt === 'number' ? raw.builtAt : null,
    sessions: raw.sessions ?? [],
  };
}

function shiftDay(iso: string, days: number): string | null {
  const base = new Date(iso).getTime();
  if (!Number.isFinite(base)) return null;
  return new Date(base + days * 86_400_000).toISOString();
}

/**
 * Deterministic test double of the Prisma slot hydration (`hydrateCatalogUpcomingSlots`
 * with `LIST_SLOT_PREVIEW_LIMIT`): rows with fewer than the card target slots get
 * extra slots, and the primary `startsAt`, labels, `timeBucket` and `sessionCount`
 * follow the new slot list — exactly the fields the real hydration rewrites.
 * Slot instants are derived from the row itself (no clock, no DB), so both arms and
 * every run see the same values.
 */
export function emulateCatalogSlotHydration(
  sessions: PublicSessionDto[],
  slotLimit = LIST_SLOT_PREVIEW_LIMIT,
): PublicSessionDto[] {
  const targetSlotCount = Math.min(CARD_SLOT_TARGET, Math.max(1, slotLimit));
  return sessions.map((session) => {
    const provider = session.purchaseProvider;
    if (provider !== 'TEPLOHOD' && provider !== 'TICKETSCLOUD') return session;
    const existing = session.upcomingSlots || [];
    if (existing.length >= targetSlotCount) return session;

    const timeZone = session.timeZone || 'Europe/Moscow';
    const hydrated: NonNullable<PublicSessionDto['upcomingSlots']> = [];
    const seenStartsAt = new Set<string>();
    for (const slot of existing) {
      const startsAt = normalizeStartsAt(slot.startsAt);
      if (!startsAt || seenStartsAt.has(startsAt)) continue;
      seenStartsAt.add(startsAt);
      hydrated.push({ ...slot });
    }

    const anchor = hydrated[hydrated.length - 1]?.startsAt || normalizeStartsAt(session.startsAt);
    const declared = Math.max(1, Number(session.sessionCount || 1));
    const wanted = Math.min(slotLimit, Math.max(hydrated.length + 1, Math.min(declared, slotLimit)));
    for (let index = 1; hydrated.length < wanted && anchor && index <= 16; index += 1) {
      const startsAt = shiftDay(anchor, index);
      if (!startsAt || seenStartsAt.has(startsAt)) continue;
      seenStartsAt.add(startsAt);
      const timeLabel = formatTime(startsAt, timeZone);
      if (seenStartsAt.has(`clock:${startsAt.slice(0, 10)}|${timeLabel}`)) continue;
      seenStartsAt.add(`clock:${startsAt.slice(0, 10)}|${timeLabel}`);
      hydrated.push({
        id: `${session.id}-hydrated-slot-${hydrated.length}`,
        eventId: session.id,
        startsAt,
        endsAt: null,
        dateLabel: formatDate(startsAt, timeZone),
        timeLabel,
        timeBucket: timeBucket(startsAt, timeZone),
        timeZone,
        purchaseUrl: session.purchaseUrl ?? null,
      } as NonNullable<PublicSessionDto['upcomingSlots']>[number]);
    }

    if (hydrated.length <= existing.length) return session;
    const primary = hydrated[0];
    return {
      ...session,
      upcomingSlots: hydrated,
      sessionCount: Math.max(session.sessionCount || 0, hydrated.length),
      ...(primary?.startsAt
        ? {
            startsAt: primary.startsAt,
            dateLabel: primary.dateLabel,
            timeLabel: primary.timeLabel,
            timeBucket: primary.timeBucket,
          }
        : {}),
    };
  });
}

/** Drop every N-th session to build a second, clearly different snapshot. */
export function subsetAuditSessions(sessions: PublicSessionDto[], everyNth = 5): PublicSessionDto[] {
  return sessions.filter((_, index) => index % everyNth !== 0);
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Hydration double that *moves the primary slot*, the shape a real DB hydration
 * takes when the snapshot predates a session: `hydrateCatalogUpcomingSlots`
 * replaces `upcomingSlots` with the DB rows ordered by `startsAt`, so an earlier
 * session the snapshot did not know becomes the primary and rewrites `startsAt`,
 * `timeLabel` and `timeBucket`.
 *
 * Every row gets one earlier slot on the previous local day, at 19:00 when the
 * snapshot primary is daytime (day -> evening) and at 11:00 when it is evening or
 * night (evening -> day). R2 keeps filtering on the snapshot `timeBucket` and
 * renders the card from the hydrated primary, so the two buckets legitimately
 * differ and both directions must stay in parity.
 */
export function emulateCatalogSlotHydrationWithMovedPrimary(
  sessions: PublicSessionDto[],
  slotLimit = LIST_SLOT_PREVIEW_LIMIT,
): PublicSessionDto[] {
  const targetSlotCount = Math.min(CARD_SLOT_TARGET, Math.max(1, slotLimit));
  return sessions.map((session) => {
    const provider = session.purchaseProvider;
    if (provider !== 'TEPLOHOD' && provider !== 'TICKETSCLOUD') return session;
    const timeZone = session.timeZone || 'Europe/Moscow';
    const existing = session.upcomingSlots || [];
    const anchor = normalizeStartsAt(existing[0]?.startsAt || session.startsAt);
    if (!anchor) return session;
    const anchorInstant = new Date(anchor);
    const parts = getLocalDateParts(anchorInstant, timeZone);
    if (!parts) return session;
    const snapshotEvening = timeBucket(anchor, timeZone) === 'evening' || timeBucket(anchor, timeZone) === 'night';
    const previousDay = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - 1));
    const localStamp = `${previousDay.getUTCFullYear()}-${pad2(previousDay.getUTCMonth() + 1)}-${pad2(
      previousDay.getUTCDate(),
    )}T${pad2(snapshotEvening ? 11 : 19)}:00`;
    const startsAt = wallClockInTimeZoneToUtc(localStamp, timeZone);
    if (!startsAt) return session;

    const hydrated: NonNullable<PublicSessionDto['upcomingSlots']> = [
      {
        id: `${session.id}-db-earlier-slot`,
        eventId: session.id,
        startsAt,
        endsAt: null,
        dateLabel: formatDate(startsAt, timeZone),
        timeLabel: formatTime(startsAt, timeZone),
        timeBucket: timeBucket(startsAt, timeZone),
        timeZone,
        purchaseUrl: session.purchaseUrl ?? null,
      } as NonNullable<PublicSessionDto['upcomingSlots']>[number],
      ...existing.slice(0, Math.max(0, targetSlotCount - 1)).map((slot) => ({ ...slot })),
    ];
    if (hydrated.length > slotLimit) hydrated.length = slotLimit;
    const primary = hydrated[0];
    return {
      ...session,
      upcomingSlots: hydrated,
      sessionCount: Math.max(session.sessionCount || 0, hydrated.length),
      ...(primary?.startsAt
        ? {
            startsAt: primary.startsAt,
            dateLabel: primary.dateLabel,
            timeLabel: primary.timeLabel,
            timeBucket: primary.timeBucket,
          }
        : {}),
    };
  });
}
