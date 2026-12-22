import { getSessionDateParts, parseSessionStartsAt } from '@/lib/datetime';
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
 * Rows without any concrete start (open-date products) cannot belong to a
 * specific weekend and are dropped. Slots that are already gone or explicitly
 * sold out (`vacant === 0`) do not hold a row in the block.
 */

export type WeekendCatalogLike = {
  id: string;
  startsAt?: string | null;
  vacant?: number | null;
  upcomingSlots?: ReadonlyArray<{ startsAt?: string | null; vacant?: number | null }> | null;
  eventPageSlug?: string | null;
  eventPageIndexableSlug?: string | null;
  slug?: string | null;
  groupKey?: string | null;
};

export type WeekendSplitResult<T> = {
  current: T[];
  next: T[];
};

type Candidate = { startsAt: string; startMs: number; day: string; vacant: number | null };

function candidateKey(item: WeekendCatalogLike): string {
  return (
    String(item.eventPageSlug || '').trim() ||
    String(item.eventPageIndexableSlug || '').trim() ||
    String(item.slug || '').trim() ||
    String(item.groupKey || '').trim() ||
    item.id
  );
}

function isAvailable(vacant: number | null): boolean {
  return vacant == null || vacant > 0;
}

function collectCandidates(item: WeekendCatalogLike, timeZone: string): Candidate[] {
  const raw: Array<{ startsAt: string | null | undefined; vacant: number | null }> = [];
  for (const slot of item.upcomingSlots || []) {
    raw.push({ startsAt: slot.startsAt, vacant: slot.vacant ?? item.vacant ?? null });
  }
  raw.push({ startsAt: item.startsAt, vacant: item.vacant ?? null });

  const out: Candidate[] = [];
  for (const entry of raw) {
    const startsAt = String(entry.startsAt || '').trim();
    if (!startsAt) continue;
    const date = parseSessionStartsAt(startsAt);
    const startMs = date.getTime();
    if (!Number.isFinite(startMs)) continue;
    if (!isAvailable(entry.vacant ?? null)) continue;
    const parts = getSessionDateParts(startsAt, timeZone);
    if (!parts) continue;
    out.push({
      startsAt,
      startMs,
      day: isoCivilDay({ year: parts.year, month: parts.month, day: parts.day }),
      vacant: entry.vacant ?? null,
    });
  }
  return out;
}

function firstMatch(candidates: readonly Candidate[], startDay: string, endDay: string): Candidate | null {
  let best: Candidate | null = null;
  for (const candidate of candidates) {
    if (candidate.day < startDay || candidate.day > endDay) continue;
    if (!best || candidate.startMs < best.startMs) best = candidate;
  }
  return best;
}

export function splitCatalogItemsByWeekend<T extends WeekendCatalogLike>(
  items: readonly T[],
  windows: WeekendWindows,
  now: Date = new Date(),
): WeekendSplitResult<T> {
  const nowMs = now.getTime();
  const currentByKey = new Map<string, { item: T; startMs: number }>();
  const nextByKey = new Map<string, { item: T; startMs: number }>();

  for (const item of items) {
    const candidates = collectCandidates(item, windows.timeZone).filter((candidate) => candidate.startMs >= nowMs);
    if (!candidates.length) continue;

    const key = candidateKey(item);
    const currentMatch = firstMatch(candidates, windows.current.startDay, windows.current.endDay);
    if (currentMatch) {
      const existing = currentByKey.get(key);
      if (!existing || currentMatch.startMs < existing.startMs) {
        currentByKey.set(key, { item, startMs: currentMatch.startMs });
      }
      continue;
    }
    const nextMatch = firstMatch(candidates, windows.next.startDay, windows.next.endDay);
    if (nextMatch) {
      const existing = nextByKey.get(key);
      if (!existing || nextMatch.startMs < existing.startMs) {
        nextByKey.set(key, { item, startMs: nextMatch.startMs });
      }
    }
  }

  const sorted = (bucket: Map<string, { item: T; startMs: number }>) =>
    [...bucket.values()].sort((a, b) => a.startMs - b.startMs).map((entry) => entry.item);

  return { current: sorted(currentByKey), next: sorted(nextByKey) };
}
