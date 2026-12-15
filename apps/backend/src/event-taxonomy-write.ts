import { validateReviewedEventSubtype } from './catalog-taxonomy.js';

export interface ReviewedEventCatalogType {
  eventId: string;
  subtype: string;
  reviewed: true;
}

type WriteDb = {
  event: {
    updateMany(args: {
      where: { id: string; catalogReadPreparedAt: null | { not: null }; catalogReadSubtype?: string | null };
      data: { catalogReadSubtype: string; catalogReadPreparedAt: Date };
    }): Promise<{ count: number }>;
  };
};

/** This write path only consumes a confirmed type. It never overwrites a previous decision. */
export async function saveReviewedEventCatalogType(
  db: WriteDb,
  input: ReviewedEventCatalogType,
  preparedAt = new Date(),
): Promise<boolean> {
  if (input.reviewed !== true || !/^[a-zA-Z0-9_-]{1,128}$/.test(input.eventId)) {
    throw new Error('Explicit review and a stable event ID are required');
  }
  const subtype = validateReviewedEventSubtype(input.subtype);
  const result = await db.event.updateMany({
    where: { id: input.eventId, catalogReadPreparedAt: null },
    data: { catalogReadSubtype: subtype, catalogReadPreparedAt: preparedAt },
  });
  return result.count === 1;
}

/** Explicit editorial correction; import always bypasses this and never overwrites prepared values. */
export async function replaceReviewedEventCatalogType(
  db: WriteDb,
  input: ReviewedEventCatalogType & { expectedSubtype: string | null },
  preparedAt = new Date(),
): Promise<boolean> {
  if (input.reviewed !== true || !/^[a-zA-Z0-9_-]{1,128}$/.test(input.eventId)) {
    throw new Error('Explicit review and a stable event ID are required');
  }
  const subtype = validateReviewedEventSubtype(input.subtype);
  const expected = input.expectedSubtype === null ? null : validateReviewedEventSubtype(input.expectedSubtype);
  const result = await db.event.updateMany({
    where: { id: input.eventId, catalogReadPreparedAt: { not: null }, catalogReadSubtype: expected },
    data: { catalogReadSubtype: subtype, catalogReadPreparedAt: preparedAt },
  });
  return result.count === 1;
}