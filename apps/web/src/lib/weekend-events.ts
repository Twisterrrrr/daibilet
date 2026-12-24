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

type SlotEntry = {
  startMs: number;
  startsAt: string;
  vacant: number | null;
  purchaseUrl: string | null;
  fromSlot: boolean;
};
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
  const remember = (
    rawStart: string | null | undefined,
    vacant: number | null,
    purchaseUrl: string | null,
    fromSlot: boolean,
  ) => {
    const startsAt = String(rawStart || '').trim();
    if (!startsAt) return;
    const startMs = parseSessionStartsAt(startsAt).getTime();
    if (!Number.isFinite(startMs)) return;
    const previous = byStart.get(startMs);
    if (previous && (previous.fromSlot || (previous.vacant != null && vacant == null))) return;
    const resolvedVacant = vacant ?? (fromSlot ? null : previous?.vacant ?? null);
    // QA 2026-12-24: a slot may carry its own purchase link; the card must open
    // the matched slot, not the row's representative show.
    const resolvedUrl = purchaseUrl ?? previous?.purchaseUrl ?? null;
    byStart.set(startMs, {
      startMs,
      startsAt,
      vacant: resolvedVacant,
      purchaseUrl: resolvedUrl,
      fromSlot: fromSlot || Boolean(previous?.fromSlot),
    });
  };

  remember(item.startsAt, item.vacant ?? null, item.purchaseUrl ?? null, false);
  for (const slot of item.upcomingSlots || []) {
    // The public list DTO carries `vacant` only for the representative slot
    // (`item.startsAt`): per-slot availability is not sent, so an extra slot is
    // «unknown» rather than «sold out». Inheriting the representative value
    // used to drop every later slot as soon as the nearest one was sold out.
    remember(slot.startsAt, slot.vacant ?? null, slot.purchaseUrl ?? null, true);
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
    // QA 2026-12-24: the card buys exactly the matched slot. A slot without its
    // own link must not borrow the representative session's purchaseUrl — that
    // opened the wrong show.
    purchaseUrl: matched.purchaseUrl ?? null,
    sessionCount: windowCandidates.length,
    upcomingSlots: windowCandidates.map((candidate) => ({
      startsAt: candidate.startsAt,
      vacant: candidate.vacant,
      ...(candidate.purchaseUrl ? { purchaseUrl: candidate.purchaseUrl } : {}),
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

type SlotPreview = { startsAt?: string | null; vacant?: number | null; purchaseUrl?: string | null };

function startMsOf(startsAt: string | null | undefined): number {
  const raw = String(startsAt || '').trim();
  if (!raw) return Number.NaN;
  return parseSessionStartsAt(raw).getTime();
}

/**
 * QA 2026-12-24: both window requests are padded by a day and the catalog
 * accepts a row when ANY of its slots falls into the range, so the same row id
 * can arrive twice with different slot previews (a buffered Friday slot in the
 * current response, the real next-Saturday slot in the next one). Keeping only
 * the first row dropped such an event from both blocks; rows are merged by id
 * and their slot previews are unioned instead.
 */
export function mergeWeekendCatalogRows<T extends WeekendCatalogLike>(rows: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const row of rows) {
    if (!row) continue;
    const id = String(row.id || '').trim();
    if (!id) continue;
    const existing = byId.get(id);
    byId.set(id, existing ? mergeWeekendRows(existing, row) : row);
  }
  return [...byId.values()];
}

function mergeWeekendRows<T extends WeekendCatalogLike>(first: T, second: T): T {
  const slots: SlotPreview[] = [];
  const seen = new Set<string>();
  const remember = (slot: SlotPreview) => {
    const startsAt = String(slot?.startsAt || '').trim();
    if (!startsAt || seen.has(startsAt)) return;
    seen.add(startsAt);
    slots.push({ ...slot, startsAt });
  };
  for (const slot of first.upcomingSlots || []) remember(slot);
  for (const slot of second.upcomingSlots || []) remember(slot);
  // The representative start of each response is a real slot too.
  remember({ startsAt: first.startsAt, vacant: first.vacant ?? null });
  remember({ startsAt: second.startsAt, vacant: second.vacant ?? null });

  const firstMs = startMsOf(first.startsAt);
  const secondMs = startMsOf(second.startsAt);
  const primaryIsFirst = Number.isFinite(firstMs) && (!Number.isFinite(secondMs) || firstMs <= secondMs);
  const primary = primaryIsFirst ? first : second;
  const sortValue = (slot: SlotPreview) => {
    const ms = startMsOf(slot.startsAt);
    return Number.isFinite(ms) ? ms : Number.MAX_SAFE_INTEGER;
  };
  slots.sort((a, b) => sortValue(a) - sortValue(b));

  return {
    ...primary,
    upcomingSlots: slots,
  } as T;
}
