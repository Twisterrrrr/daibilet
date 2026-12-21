import { isFutureSlotStart } from './catalog-availability.js';
import type { PublicSessionDto } from './types/public.js';

export type CatalogUpcomingSlot = NonNullable<PublicSessionDto['upcomingSlots']>[number];

/**
 * Snapshot slots stay "upcoming" until the next catalog rebuild. Drop the
 * ones that already started so a stale snapshot never presents a passed
 * session as bookable (2026-12-21: New Year landing opened finished events).
 * Uses the same 15-minute start grace as the catalog SQL gate.
 */
export function pruneStartedUpcomingSlots(
  slots: CatalogUpcomingSlot[] | undefined,
  nowMs: number = Date.now(),
): CatalogUpcomingSlot[] {
  return (slots || []).filter((slot) => isFutureSlotStart(slot.startsAt, undefined, nowMs));
}

/**
 * Union of freshly hydrated DB slots and still-future cached slots. DB rows
 * win on identical start instants; duplicates by start or by local clock label
 * are collapsed, output is chronological and capped at `limit`.
 */
export function mergeUpcomingCatalogSlots(
  hydrated: CatalogUpcomingSlot[],
  cachedFuture: CatalogUpcomingSlot[] | undefined,
  limit: number,
): CatalogUpcomingSlot[] {
  const merged: CatalogUpcomingSlot[] = [];
  const seenStartsAt = new Set<string>();
  const seenClock = new Set<string>();
  const push = (slot: CatalogUpcomingSlot) => {
    if (merged.length >= limit || !slot.startsAt) return;
    if (seenStartsAt.has(slot.startsAt)) return;
    const clockKey = `${slot.startsAt.slice(0, 10)}|${slot.timeLabel}`;
    if (seenClock.has(clockKey)) return;
    seenStartsAt.add(slot.startsAt);
    seenClock.add(clockKey);
    merged.push(slot);
  };
  for (const slot of hydrated) push(slot);
  for (const slot of cachedFuture || []) push(slot);
  return merged.sort((left, right) => {
    const leftMs = Date.parse(left.startsAt);
    const rightMs = Date.parse(right.startsAt);
    const leftRank = Number.isFinite(leftMs) ? leftMs : Number.MAX_SAFE_INTEGER;
    const rightRank = Number.isFinite(rightMs) ? rightMs : Number.MAX_SAFE_INTEGER;
    return leftRank - rightRank;
  });
}