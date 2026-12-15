import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { prisma, disconnectPrisma } from '@daibilet/db';
import type { Prisma } from '@daibilet/db';
import { sql } from '@daibilet/db/sql';
import { requiresPreparedCatalogEvent, validateReviewedEventSubtype } from '../src/catalog-taxonomy.js';
import { buildPublicEventDto } from '../src/public-event.dto.js';

type Candidate = { slug: string; ownerId: string };
type Binding = { slug: string; eventId: string; subtype: string | null; preparedAt: Date | null; alias: boolean };
type Reader = Pick<Prisma.TransactionClient, '$queryRaw'>;
const [action, file, cutoffArg] = process.argv.slice(2);
if (!['--check', '--apply-legacy-proof'].includes(action ?? '') || !file || !cutoffArg || process.argv.length !== 5) {
  throw new Error('Usage: tsx scripts/preserve-legacy-event-routes.ts --check|--apply-legacy-proof <manifest.json> <ISO cutoff>');
}
const cutoff = new Date(cutoffArg);
if (!Number.isFinite(cutoff.getTime()) || cutoff > new Date() || requiresPreparedCatalogEvent()) {
  throw new Error('A nonfuture cutoff and DAIBILET_EVENTS_SAVED_TAXONOMY off are required');
}
const candidates: Candidate[] = JSON.parse(fs.readFileSync(file, 'utf8'));
if (!Array.isArray(candidates) || !candidates.length || candidates.some((r) =>
  !r || typeof r.slug !== 'string' || !/^[\p{L}0-9_-]{1,200}$/u.test(r.slug) ||
    typeof r.ownerId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(r.ownerId)
)) throw new Error('Expected explicit legacy slug and EventPage owner ID for each route');

async function findVerifiedBinding(db: Reader, row: Candidate): Promise<Binding> {
  const matches = await db.$queryRaw<Binding[]>(sql`
    SELECT p.slug, e.id AS "eventId", e."catalogReadSubtype" AS subtype,
      e."catalogReadPreparedAt" AS "preparedAt", lower(p.slug) <> lower(${row.slug}) AS alias
    FROM "EventPage" p JOIN "EventPageEvent" l ON l."eventPageId"=p.id AND l.position=0
    JOIN "Event" e ON e.id=l."eventId"
    WHERE p.id=${row.ownerId} AND p.status='READY' AND p."publishedAt" IS NOT NULL
      AND p."publishedAt" <= ${cutoff}
      AND (
        lower(p.slug)=lower(${row.slug}) OR (
          NOT EXISTS (SELECT 1 FROM "EventPage" other JOIN "EventPageEvent" ol ON ol."eventPageId"=other.id WHERE lower(other.slug)=lower(${row.slug}))
          AND EXISTS (
            SELECT 1 FROM "EventPageRoute" route
            WHERE route."eventPageId"=p.id AND lower(route.path)=lower(${'/events/' + row.slug})
              AND route.kind='HISTORICAL' AND route.source LIKE 'eventpage-merge:%'
              AND route."createdAt" <= ${cutoff}
          )
        )
      )
  `);
  if (matches.length !== 1) throw new Error('Unverified legacy route binding');
  return matches[0]!;
}

async function main() {
  const proof: Array<{ row: Candidate; binding: Binding }> = [];
  const byId = new Map<string, string | null>();
  const seen = new Set<string>();
  for (const row of candidates) {
    const key = row.slug.toLowerCase();
    if (seen.has(key)) throw new Error('Duplicate legacy route');
    seen.add(key);
  }

  // Bounded read-only preflight through the public DTO builder; each exact URL
  // is still verified independently before the single write transaction.
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(6, candidates.length) }, async () => {
    while (cursor < candidates.length) {
      const row = candidates[cursor++]!;
      const binding = await findVerifiedBinding(prisma, row);
      const legacy = await buildPublicEventDto(row.slug, true, { sessionsOffset: 0, sessionsLimit: 10 });
      if (!legacy || legacy.eventPage?.slug !== binding.slug ||
          legacy.eventPageRoute?.published !== true ||
          (legacy.eventPageRoute?.historicalAlias === true) !== binding.alias) {
        throw new Error('Legacy endpoint did not serve the verified published owner');
      }
      const type = legacy.event.catalogSubcategory?.slug ?? null;
      if (type !== null) validateReviewedEventSubtype(type);
      if ((binding.preparedAt !== null && binding.subtype !== type) || (byId.has(binding.eventId) && byId.get(binding.eventId) !== type)) {
        throw new Error('Conflicting legacy taxonomy; existing types must not be overwritten');
      }
      byId.set(binding.eventId, type);
      proof.push({ row, binding });
    }
  }));

  let written = 0;
  if (action === '--apply-legacy-proof') {
    await prisma.$transaction(async (tx) => {
      for (const {row, binding} of proof) {
        const current = await findVerifiedBinding(tx, row);
        if (current.eventId !== binding.eventId || current.alias !== binding.alias ||
            current.slug !== binding.slug || current.subtype !== binding.subtype ||
            String(current.preparedAt) !== String(binding.preparedAt)) {
          throw new Error('Legacy route binding changed; no preparation applied');
        }
      }
      for (const [id, subtype] of byId) {
        const existing = await tx.event.findUniqueOrThrow({ where: { id }, select: { catalogReadPreparedAt: true, catalogReadSubtype: true } });
        if (existing.catalogReadPreparedAt !== null) {
          if (existing.catalogReadSubtype !== subtype) throw new Error('Prepared type changed; no preparation applied');
          continue;
        }
        const result = await tx.event.updateMany({ where: { id, catalogReadPreparedAt: null },
          data: { catalogReadSubtype: subtype, catalogReadPreparedAt: cutoff } });
        if (result.count !== 1) throw new Error('Concurrent preparation; no preparation applied');
        written++;
      }
    }, { timeout: 30000, isolationLevel: 'Serializable' });
  }
  const verifiedBindingSha256 = createHash('sha256').update(JSON.stringify(
    proof.map(({ row, binding }) => [row.slug, row.ownerId, binding.slug, binding.eventId, binding.alias, byId.get(binding.eventId)])
      .sort((a, b) => String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0),
  )).digest('hex');
  console.log(JSON.stringify({ verifiedRoutes: proof.length, verifiedPrimaryEvents: byId.size, written, verifiedBindingSha256 }));
}
try { await main(); } finally { await disconnectPrisma(); }
