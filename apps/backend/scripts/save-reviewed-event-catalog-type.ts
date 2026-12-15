import { prisma } from '@daibilet/db';
import { saveReviewedEventCatalogType } from '../src/event-taxonomy-write.js';

const [mode, eventId, subtype] = process.argv.slice(2);
if (mode !== '--apply-reviewed-type' || !eventId || !subtype || process.argv.length !== 5) {
  throw new Error('Usage: tsx scripts/save-reviewed-event-catalog-type.ts --apply-reviewed-type <event-id> <subtype>');
}
try {
  const saved = await saveReviewedEventCatalogType(prisma, { eventId, subtype, reviewed: true });
  if (!saved) throw new Error('Event not found or a previous catalog type is already preserved');
  console.log('Prepared reviewed catalog type');
} finally {
  await prisma.$disconnect();
}
