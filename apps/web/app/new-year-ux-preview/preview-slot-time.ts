import { parseSessionStartsAt } from '@/lib/datetime';

/**
 * Catalog snapshots are rebuilt on a timer and can lag behind "now".
 * A session that already started must not be offered as upcoming on the
 * landing, otherwise the widget opens on a finished event (2026-12-21).
 */
export function isPreviewSlotUpcoming(
  slot: { startsAt?: string | null } | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const value = slot?.startsAt;
  if (!value) return false;
  const start = parseSessionStartsAt(value);
  if (Number.isNaN(start.getTime())) return false;
  return start.getTime() >= nowMs;
}