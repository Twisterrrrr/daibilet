/**
 * D01 stage 3 — parity with REAL DB slot hydration, not a stub.
 *
 * `dto-d01-oracle.test.ts` drives R2 with `hydrateSlotsFromDb: false`, so the
 * Prisma hydration never runs. This test runs the production hydration
 * (`hydrateCatalogUpcomingSlots` through Prisma) against a stand Postgres:
 * rows are seeded, the catalog pipeline is called with default options, and
 * the hydrated slots must actually appear before full-vs-projection parity is
 * compared.
 *
 * Stand only:
 *   docker run -d --name d01-stand-pg -e POSTGRES_PASSWORD=stand \
 *     -e POSTGRES_USER=stand -e POSTGRES_DB=d01stand -p 5455:5432 postgres:17-alpine
 *   (from packages/db) DATABASE_URL=postgresql://stand:stand@127.0.0.1:5455/d01stand \
 *     node ./node_modules/prisma/build/index.js db push --accept-data-loss
 *   D01_STAND_DATABASE_URL=postgresql://stand:stand@127.0.0.1:5455/d01stand \
 *     node --test src/dto-d01-hydration-db.test.ts
 *
 * Without D01_STAND_DATABASE_URL the test is SKIPPED, never silently passed.
 * Nothing here touches MSK, R2 or production.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { PublicSessionDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = path.join(here, '../../../experiments/dto-d01/fixtures/golden-v3-snapshot.json');
const standUrl = process.env.D01_STAND_DATABASE_URL;
const SEED_TAG = 'd01-stand-';

const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')) as { sessions: PublicSessionDto[] };
const rows = snapshot.sessions;

const target = rows.find(
  (row) =>
    (row.purchaseProvider === 'TICKETSCLOUD' || row.purchaseProvider === 'TEPLOHOD') &&
    (row.groupEventIds?.length ?? 0) >= 2 &&
    // hydrateCatalogUpcomingSlots only re-hydrates rows whose preview is short.
    (row.upcomingSlots?.length ?? 0) < 3,
);
assert.ok(target, 'golden snapshot must carry a short-preview group with at least two members');

function normalize(payload: unknown): string {
  return JSON.stringify({ ...(payload as Record<string, unknown>), generatedAt: undefined });
}

test('real DB hydration: slots are fetched through Prisma and parity holds', { skip: !standUrl }, async () => {
  // The Prisma client reads DATABASE_URL on import, so the module graph for the
  // catalog pipeline is loaded only after the stand URL is in place.
  process.env.DATABASE_URL = standUrl;
  const { prisma, disconnectPrisma } = await import('@daibilet/db');
  const { buildPublicCatalogDtoFromSessions } = await import('./public-catalog.dto.js');
  const projections = (await import(
    new URL('../../../experiments/dto-d01/lib/projections.mjs', import.meta.url).href
  )) as { toListingRow: (row: PublicSessionDto) => PublicSessionDto };
  const listingRows = rows.map((row) => projections.toListingRow(row));

  const eventIds = (target.groupEventIds ?? [target.id]).slice(0, 4);
  const source = await prisma.source.upsert({
    where: { code: 'TICKETSCLOUD' },
    create: { code: 'TICKETSCLOUD', name: `${SEED_TAG}source` },
    update: {},
  });

  const seeds = eventIds.map((eventId, index) => ({
    id: eventId,
    slug: `${SEED_TAG}${index}-${eventId}`,
    title: `${SEED_TAG}${index}`,
    kind: 'RECURRING' as const,
  }));
  await prisma.event.createMany({ data: seeds, skipDuplicates: true });
  await prisma.providerLink.createMany({
    data: eventIds.map((eventId) => ({
      sourceId: source.id,
      entityKind: 'EVENT' as const,
      eventId,
      externalId: `${SEED_TAG}${eventId}`,
    })),
    skipDuplicates: true,
  });
  const startsAt = new Date(Date.now() + 48 * 3600_000);
  // hydrateCatalogUpcomingSlots only replaces the preview when the DB yields
  // more slots than the row already has (line 2103), so seed two per event.
  const seededStarts = eventIds.flatMap((_, index) => [
    new Date(startsAt.getTime() + index * 3600_000),
    new Date(startsAt.getTime() + index * 3600_000 + 1800_000),
  ]);
  await prisma.eventSession.createMany({
    data: seededStarts.map((start, index) => ({
      id: `${SEED_TAG}${index}-${eventIds[index % eventIds.length]}`,
      eventId: eventIds[index % eventIds.length] as string,
      startsAt: start,
      endsAt: new Date(start.getTime() + 5400_000),
      sourceStatus: 'widget',
      isActive: true,
    })),
    skipDuplicates: true,
  });

  try {
    const query = { city: target.citySlug, sort: 'time', limit: 24, offset: 0 } as PublicCatalogQuery;
    // No hydrateSlotsFromDb:false and no hook — this is the production hydration.
    const oracle = await buildPublicCatalogDtoFromSessions(rows, query);
    const projected = await buildPublicCatalogDtoFromSessions(listingRows, query);

    const hydrated = oracle.items.find((item) => item.id === target.id);
    assert.ok(hydrated, 'seeded group must be present on the first page');
    assert.ok(
      (hydrated.upcomingSlots?.length ?? 0) > 0,
      'Prisma hydration returned no slots — the DB path did not run, parity would be vacuous',
    );
    assert.deepEqual(
      new Set((hydrated.upcomingSlots ?? []).map((slot) => slot.startsAt)),
      new Set(seededStarts.map((start) => start.toISOString())),
      'hydrated slots must be exactly the seeded sessions',
    );
    assert.equal(normalize(projected), normalize(oracle), 'projection differs from R2 with real hydration');
  } finally {
    await prisma.eventSession.deleteMany({ where: { id: { startsWith: SEED_TAG } } });
    await prisma.providerLink.deleteMany({ where: { externalId: { startsWith: SEED_TAG } } });
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
    await disconnectPrisma();
  }
});
