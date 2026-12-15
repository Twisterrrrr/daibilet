import { prisma } from '@daibilet/db';
import { replaceReviewedEventCatalogType, saveReviewedEventCatalogType } from '../src/event-taxonomy-write.js';

const [mode, eventId, subtype, expected, ...extra] = process.argv.slice(2);
if (!eventId || !subtype || extra.length || !(
  (mode === '--apply-reviewed-type' && expected === undefined) ||
  (mode === '--replace-reviewed-type' && expected !== undefined)
)) {
  throw new Error('Usage: tsx scripts/save-reviewed-event-catalog-type.ts --apply-reviewed-type <event-id> <subtype> | --replace-reviewed-type <event-id> <subtype> <expected-subtype|null>');
}
try {
  const input = { eventId, subtype, reviewed: true as const };
  const saved = expected === undefined
    ? await saveReviewedEventCatalogType(prisma, input)
    : await replaceReviewedEventCatalogType(prisma, { ...input, expectedSubtype: expected === 'null' ? null : expected });
  if (!saved) throw new Error('Event not found or prepared type differs from expected state');
  console.log('Prepared reviewed catalog type');
} finally {
  await prisma.$disconnect();
}