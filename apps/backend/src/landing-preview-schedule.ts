import { createHash } from 'node:crypto';

/** A partial schedule must not masquerade as authoritative availability. */
export class LandingScheduleLimitExceeded extends Error {
  constructor() {
    super('Selected schedule exceeds the preview budget');
    this.name = 'LandingScheduleLimitExceeded';
  }
}

export class LandingScheduleGenerationMismatch extends Error {
  constructor() {
    super('Selected schedule changed during pagination');
    this.name = 'LandingScheduleGenerationMismatch';
  }
}

/** Cross-worker identity of the actual, ordered public projection, independent of the request clock. */
export function buildLandingScheduleGeneration<T>(
  window: { from: string; to: string },
  limit: number,
  rows: readonly T[],
  facets: unknown,
  project: (row: T) => unknown,
): string {
  const digest = createHash('sha256');
  // Serialized JSON strings escape embedded newlines, so records have unambiguous boundaries.
  digest.update(JSON.stringify(['new-year-preview-v1', window, limit, facets]) + '\n');
  for (const row of rows) digest.update(JSON.stringify(project(row)) + '\n');
  return digest.digest('hex');
}

export function assertLandingScheduleGeneration(offset: number, expected: string | undefined, current: string): void {
  if ((offset > 0 || expected != null) && expected !== current) throw new LandingScheduleGenerationMismatch();
}

type CalendarEventLink = { provider: 'TEPLOHOD' | 'TICKETSCLOUD'; sourceId: string; externalId: string };
type CalendarSlotLink = { sourceId: string; externalParentId: string; externalId: string };

/** An ambiguous or foreign link never inherits the representative program's widget. */
export function selectCalendarPhysicalExternalId(
  event: CalendarEventLink,
  links: readonly CalendarSlotLink[],
): string | null {
  if (event.provider === 'TEPLOHOD') return event.externalId || null;
  if (links.length !== 1) return null;
  const link = links[0]!;
  return link.sourceId === event.sourceId && (!link.externalParentId || link.externalParentId === event.externalId)
    ? link.externalId || null
    : null;
}
