import {
  formatSessionDate,
  formatSessionTime,
  getSessionDateParts,
  parseSessionStartsAt,
} from '@/lib/datetime';
import { isSessionPurchaseBlocked } from '@/lib/event-purchase';
import { isoCivilDay, type WeekendWindows } from '@/lib/weekend-window';

/**
 * Split catalog rows into the «эти выходные» / «следующие выходные» blocks.
 *
 * The catalog `from`/`to` filter matches calendar days in the server time zone
 * (`matchesCatalogDayRange`), which is off by a day for venues east/west of
 * Moscow. The loader therefore asks for a buffered range and this pure helper
 * decides the real window membership in the city time zone from each session
 * start, so a Vladivostok Saturday 00:30 stays in its own weekend.
 *
 * QA 2026-12-23 (PR-4):
 *  - the card kept the row's representative slot, so live cards showed a
 *    weekday date inside the weekend block — returned rows now carry the
 *    matched weekend slot as `startsAt/dateLabel/timeLabel` and only the window
 *    slots in `upcomingSlots`;
 *  - availability follows the shared purchase rules (`isSessionPurchaseBlocked`),
 *    so a sold-out representative slot no longer hides a live later slot and
 *    Teplohod rows with `vacant = 0` stay visible;
 *  - duplicate cards collapse by EventPage identity and by the rendered
 *    title + venue + start (twin pages such as `tvoya-moskva-2/-3`).
 *
 * Rows without any concrete start (open-date products) cannot belong to a
 * specific weekend and are dropped.
 */

export type WeekendCatalogLike = {
  id: string;
  title?: string | null;
  venue?: string | null;
  venueSlug?: string | null;
  startsAt?: string | null;
  dateLabel?: string | null;
  timeLabel?: string | null;
  vacant?: number | null;
  purchaseUrl?: string | null;
  widgetUrl?: string | null;
  purchaseReady?: boolean | null;
  purchaseProvider?: string | null;
  offerSourceCode?: string | null;
  sourceStatus?: string | null;
  eventSourceStatus?: string | null;
  kind?: string | null;
  sessionCount?: number | null;
  upcomingSlots?: ReadonlyArray<{
    startsAt?: string | null;
    vacant?: number | null;
    purchaseUrl?: string | null;
  }> | null;
  eventPageSlug?: string | null;
  eventPageIndexableSlug?: string | null;
  slug?: string | null;
  groupKey?: string | null;
};

export type WeekendSplitResult<T> = {
  current: T[];
  next: T[];
};

type SlotEntry = { startMs: number; startsAt: string; vacant: number | null; fromSlot: boolean };
type Candidate = SlotEntry & { day: string };

function candidateKey(item: WeekendCatalogLike): string {
  return (
    String(item.eventPageSlug || '').trim() ||
    String(item.eventPageIndexableSlug || '').trim() ||
    String(item.slug || '').trim() ||
    String(item.groupKey || '').trim() ||
    item.id
  );
}

function normalizeDisplayText(value: unknown): string {
  return String(value || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Same show rendered from two EventPages at the same place and time. */
function displayKey(item: WeekendCatalogLike, startMs: number): string {
  const title = normalizeDisplayText(item.title);
  if (!title) return '';
  const venue = normalizeDisplayText(item.venueSlug || item.venue);
  return `${title}|${venue}|${startMs}`;
}

/**
 * One entry per distinct start instant. Slot-level vacancy beats the row-level
 * representative value because the row only reports its nearest slot.
 */
function collectSlotEntries(item: WeekendCatalogLike): SlotEntry[] {
  const byStart = new Map<number, SlotEntry>();
  const remember = (rawStart: string | null | undefined, vacant: number | null, fromSlot: boolean) => {
    const startsAt = String(rawStart || '').trim();
    if (!startsAt) return;
    const startMs = parseSessionStartsAt(startsAt).getTime();
    if (!Number.isFinite(startMs)) return;
    const previous = byStart.get(startMs);
    if (previous && (previous.fromSlot || (previous.vacant != null && vacant == null))) return;
    const resolvedVacant = vacant ?? (fromSlot ? null : previous?.vacant ?? null);
    byStart.set(startMs, {
      startMs,
      startsAt,
      vacant: resolvedVacant,
      fromSlot: fromSlot || Boolean(previous?.fromSlot),
    });
  };

  remember(item.startsAt, item.vacant ?? null, false);
  for (const slot of item.upcomingSlots || []) {
    // The public list DTO carries `vacant` only for the representative slot
    // (`item.startsAt`): per-slot availability is not sent, so an extra slot is
    // «unknown» rather than «sold out». Inheriting the representative value
    // used to drop every later slot as soon as the nearest one was sold out.
    remember(slot.startsAt, slot.vacant ?? null, true);
  }
  return [...byStart.values()];
}

function collectCandidates(
  item: WeekendCatalogLike,
  timeZone: string,
  nowMs: number,
): Candidate[] {
  const out: Candidate[] = [];
  for (const entry of collectSlotEntries(item)) {
    if (entry.startMs < nowMs) continue;
    if (
      isSessionPurchaseBlocked({
        ...item,
        startsAt: entry.startsAt,
        vacant: entry.vacant,
      } as never)
    ) {
      continue;
    }
    const parts = getSessionDateParts(entry.startsAt, timeZone);
    if (!parts) continue;
    out.push({
      ...entry,
      day: isoCivilDay({ year: parts.year, month: parts.month, day: parts.day }),
    });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}

function inWindow(candidate: Candidate, startDay: string, endDay: string): boolean {
  return candidate.day >= startDay && candidate.day <= endDay;
}

/** Re-point the card at the matched weekend slot instead of the row's own one. */
function buildCardItem<T extends WeekendCatalogLike>(
  item: T,
  matched: Candidate,
  windowCandidates: readonly Candidate[],
  timeZone: string,
): T {
  const card = {
    ...item,
    startsAt: matched.startsAt,
    dateLabel: formatSessionDate(matched.startsAt, item.dateLabel ?? null, timeZone),
    timeLabel: formatSessionTime(matched.startsAt, item.timeLabel ?? null, timeZone),
    vacant: matched.vacant,
    sessionCount: windowCandidates.length,
    upcomingSlots: windowCandidates.map((candidate) => ({
      startsAt: candidate.startsAt,
      vacant: candidate.vacant,
    })),
  };
  return card as T;
}

type BucketEntry<T> = {
  item: T;
  matched: Candidate;
  pageKey: string;
  displayKey: string;
};

function collapseBucket<T>(entries: readonly BucketEntry<T>[]): T[] {
  const sorted = [...entries].sort((a, b) => a.matched.startMs - b.matched.startMs);
  const seenPages = new Set<string>();
  const seenDisplays = new Set<string>();
  const out: BucketEntry<T>[] = [];
  for (const entry of sorted) {
    if (seenPages.has(entry.pageKey)) continue;
    if (entry.displayKey && seenDisplays.has(entry.displayKey)) continue;
    seenPages.add(entry.pageKey);
    if (entry.displayKey) seenDisplays.add(entry.displayKey);
    out.push(entry);
  }
  return out.map((entry) => entry.item);
}

export function splitCatalogItemsByWeekend<T extends WeekendCatalogLike>(
  items: readonly T[],
  windows: WeekendWindows,
  now: Date = new Date(),
  options: { timeZone?: string } = {},
): WeekendSplitResult<T> {
  const nowMs = now.getTime();
  const timeZone = options.timeZone || windows.timeZone;
  const current: BucketEntry<T>[] = [];
  const next: BucketEntry<T>[] = [];

  for (const item of items) {
    const candidates = collectCandidates(item, timeZone, nowMs);
    if (!candidates.length) continue;
    const pageKey = candidateKey(item);
    const currentCandidates = candidates.filter((candidate) =>
      inWindow(candidate, windows.current.startDay, windows.current.endDay),
    );
    if (currentCandidates.length) {
      const matched = currentCandidates[0];
      current.push({
        item: buildCardItem(item, matched, currentCandidates, timeZone),
        matched,
        pageKey,
        displayKey: displayKey(item, matched.startMs),
      });
      continue;
    }
    const nextCandidates = candidates.filter((candidate) =>
      inWindow(candidate, windows.next.startDay, windows.next.endDay),
    );
    if (!nextCandidates.length) continue;
    const matched = nextCandidates[0];
    next.push({
      item: buildCardItem(item, matched, nextCandidates, timeZone),
      matched,
      pageKey,
      displayKey: displayKey(item, matched.startMs),
    });
  }

  return {
    current: collapseBucket(current),
    next: collapseBucket(next),
  };
}
