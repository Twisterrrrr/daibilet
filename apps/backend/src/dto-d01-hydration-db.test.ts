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
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { PublicSessionDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = path.join(here, '../../../experiments/dto-d01/fixtures/golden-v3-snapshot.json');
const standUrl = process.env.D01_STAND_DATABASE_URL;
const SEED_TAG = 'd01-stand-';

/**
 * This test DELETES Event rows by id. A stand URL must therefore be provably a
 * dedicated database: name has to start with d01stand/d01_stand, the host has
 * to be local, and production-looking names or addresses are refused outright.
 * Anything else fails the file before a single row is touched.
 */
function assertDedicatedStandDatabase(rawUrl: string): void {
  const parsed = new URL(rawUrl);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  const host = parsed.hostname;
  const refusals: string[] = [];
  if (!/^d01[-_]?stand/i.test(database)) {
    refusals.push(`database "${database}" is not a dedicated stand database (must start with d01stand or d01_stand)`);
  }
  if (/daibilet|prod|production|msk/i.test(database)) {
    refusals.push(`database "${database}" looks like a real daibilet/production database`);
  }
  const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
  if (!localHosts.has(host) && process.env.D01_STAND_ALLOW_REMOTE !== '1') {
    refusals.push(`host "${host}" is not local; set D01_STAND_ALLOW_REMOTE=1 only for a dedicated remote stand`);
  }
  if (host === '201.24.125.184') refusals.push('host is the MSK production address');
  if (refusals.length) {
    throw new Error(`D01_STAND_DATABASE_URL refused: ${refusals.join('; ')}`);
  }
}

if (standUrl) {
  assertDedicatedStandDatabase(standUrl);
}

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

const deepGroup = rows.find(
  (row) => (row.groupEventIds?.length ?? 0) >= 13 && (row.upcomingSlots?.length ?? 0) === 0,
);
assert.ok(deepGroup, 'golden snapshot must carry a 13-member group with an empty preview');

function normalize(payload: unknown): string {
  return JSON.stringify({ ...(payload as Record<string, unknown>), generatedAt: undefined });
}

interface SeedPlan {
  /** Sessions created per event: a number for all, or one value per event. */
  sessionsPerEvent: number | number[];
}

interface SeededGroup {
  starts: Date[];
  eventIds: string[];
  sessionIds: string[];
  providerLinkIds: string[];
  createdSourceId: string | null;
}

/**
 * Seeds events, provider links and sessions for one group.
 *
 * The stand database must be empty for these ids: if any id already exists the
 * test aborts instead of touching a row it did not create. Every row created
 * here gets an explicit id, so cleanup deletes exactly these ids and nothing
 * else — no prefix-wide deletes.
 */
async function seedGroup(
  prisma: Awaited<typeof import('@daibilet/db')>['prisma'],
  eventIds: string[],
  plan: SeedPlan,
): Promise<SeededGroup> {
  const existing = await prisma.event.findMany({ where: { id: { in: eventIds } }, select: { id: true } });
  assert.equal(
    existing.length,
    0,
    `stand database is not clean: ${existing.length} seeded id(s) already exist; refusing to touch them`,
  );

  const existingSource = await prisma.source.findUnique({
    where: { code: 'TICKETSCLOUD' },
    select: { id: true },
  });
  const source =
    existingSource ??
    (await prisma.source.create({
      data: { id: `${SEED_TAG}source`, code: 'TICKETSCLOUD', name: `${SEED_TAG}source` },
    }));

  await prisma.event.createMany({
    data: eventIds.map((eventId, index) => ({
      id: eventId,
      slug: `${SEED_TAG}${index}-${eventId}`,
      title: `${SEED_TAG}${index}`,
      kind: 'RECURRING' as const,
    })),
  });

  const providerLinkIds = eventIds.map((eventId) => `${SEED_TAG}pl-${eventId}`);
  await prisma.providerLink.createMany({
    data: eventIds.map((eventId, index) => ({
      id: providerLinkIds[index] as string,
      sourceId: source.id,
      entityKind: 'EVENT' as const,
      eventId,
      externalId: `${SEED_TAG}${eventId}`,
    })),
  });

  const base = new Date(Date.now() + 48 * 3600_000);
  const perEvent = Array.isArray(plan.sessionsPerEvent)
    ? plan.sessionsPerEvent
    : eventIds.map(() => plan.sessionsPerEvent as number);
  const starts: Date[] = [];
  const sessionIds: string[] = [];
  const rowsToCreate: Array<{ id: string; eventId: string; startsAt: Date; endsAt: Date }> = [];
  eventIds.forEach((eventId, eventIndex) => {
    const count = perEvent[eventIndex] ?? 0;
    for (let i = 0; i < count; i += 1) {
      const start = new Date(base.getTime() + eventIndex * 3600_000 + i * 1800_000);
      const id = `${SEED_TAG}${eventIndex}-${i}-${eventId}`;
      starts.push(start);
      sessionIds.push(id);
      rowsToCreate.push({
        id,
        eventId,
        startsAt: start,
        endsAt: new Date(start.getTime() + 5400_000),
      });
    }
  });
  if (rowsToCreate.length) {
    await prisma.eventSession.createMany({
      data: rowsToCreate.map((row) => ({ ...row, sourceStatus: 'widget', isActive: true })),
    });
  }
  return {
    starts,
    eventIds,
    sessionIds,
    providerLinkIds,
    createdSourceId: existingSource ? null : source.id,
  };
}

/** Deletes exactly the rows seedGroup created, by their explicit ids. */
async function cleanupGroup(
  prisma: Awaited<typeof import('@daibilet/db')>['prisma'],
  seeded: SeededGroup,
): Promise<void> {
  if (seeded.sessionIds.length) {
    await prisma.eventSession.deleteMany({ where: { id: { in: seeded.sessionIds } } });
  }
  if (seeded.providerLinkIds.length) {
    await prisma.providerLink.deleteMany({ where: { id: { in: seeded.providerLinkIds } } });
  }
  await prisma.event.deleteMany({ where: { id: { in: seeded.eventIds } } });
  if (seeded.createdSourceId) {
    await prisma.source.deleteMany({ where: { id: seeded.createdSourceId } });
  }
}
test('real DB hydration: slots are fetched through Prisma and parity holds', { skip: !standUrl }, async () => {
  // The Prisma client reads DATABASE_URL on import, so the module graph for the
  // catalog pipeline is loaded only after the stand URL is in place.
  process.env.DATABASE_URL = standUrl;
  const { prisma } = await import('@daibilet/db');
  const { buildPublicCatalogDtoFromSessions } = await import('./public-catalog.dto.js');
  const projections = (await import(
    new URL('../../../experiments/dto-d01/lib/projections.mjs', import.meta.url).href
  )) as { toListingRow: (row: PublicSessionDto) => PublicSessionDto };
  const listingRows = rows.map((row) => projections.toListingRow(row));

  const eventIds = (target.groupEventIds ?? [target.id]).slice(0, 4);
  // hydrateCatalogUpcomingSlots only replaces the preview when the DB yields
  // more slots than the row already has (line 2103), so seed two per event.
  const seeded = await seedGroup(prisma, eventIds, { sessionsPerEvent: 2 });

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
      new Set(seeded.starts.map((start) => start.toISOString())),
      'hydrated slots must be exactly the seeded sessions',
    );
    assert.equal(normalize(projected), normalize(oracle), 'projection differs from R2 with real hydration');
  } finally {
    await cleanupGroup(prisma, seeded);
  }
});

test('13th group member: the only session lives there, cap-12 starves it', { skip: !standUrl }, async () => {
  process.env.DATABASE_URL = standUrl;
  const { prisma } = await import('@daibilet/db');
  const { buildPublicCatalogDtoFromSessions } = await import('./public-catalog.dto.js');
  const projections = (await import(
    new URL('../../../experiments/dto-d01/lib/projections.mjs', import.meta.url).href
  )) as { toListingRow: (row: PublicSessionDto) => PublicSessionDto };
  const listingRows = rows.map((row) => projections.toListingRow(row));

  const eventIds = deepGroup.groupEventIds ?? [];
  assert.equal(eventIds.length, 13);
  // Every member exists with a provider link (so hydration keeps it in
  // pickHydrationEventIds), but only the 13th has a session.
  const seeded = await seedGroup(
    prisma,
    eventIds,
    { sessionsPerEvent: eventIds.map((_, index) => (index === 12 ? 1 : 0)) },
  );
  assert.equal(seeded.starts.length, 1);

  try {
    const query = { city: deepGroup.citySlug, sort: 'time', limit: 24, offset: 0 } as PublicCatalogQuery;
    const oracle = await buildPublicCatalogDtoFromSessions(rows, query);
    const hydrated = oracle.items.find((item) => item.id === deepGroup.id);
    assert.ok(hydrated, 'deep group must be present on the first page');
    assert.deepEqual(
      (hydrated.upcomingSlots ?? []).map((slot) => slot.startsAt),
      [seeded.starts[0]?.toISOString()],
      'the session of the 13th member must be hydrated',
    );
    assert.equal(hydrated.upcomingSlots?.[0]?.eventId, eventIds[12], 'slot must belong to the 13th member');

    // Third arm: the D01 listing projection itself, on the same stand database.
    // It must hydrate the 13th member exactly like R2 and stay byte-identical.
    const projected = await buildPublicCatalogDtoFromSessions(listingRows, query);
    const projectedItem = projected.items.find((item) => item.id === deepGroup.id);
    assert.ok(projectedItem, 'projected group must still be listed');
    assert.deepEqual(
      (projectedItem.upcomingSlots ?? []).map((slot) => slot.startsAt),
      [seeded.starts[0]?.toISOString()],
      'the listing projection must hydrate the session of the 13th member',
    );
    assert.equal(projectedItem.upcomingSlots?.[0]?.eventId, eventIds[12]);
    assert.equal(normalize(projected), normalize(oracle), 'projection differs from R2 on the >12 group');

    // Mutation: the old 12-id cap must lose exactly this slot. If it does not,
    // the scenario would not catch the regression it exists for.
    const cappedRows = rows.map((row) => ({ ...row, groupEventIds: (row.groupEventIds ?? []).slice(0, 12) }));
    const capped = await buildPublicCatalogDtoFromSessions(cappedRows, query);
    const cappedItem = capped.items.find((item) => item.id === deepGroup.id);
    assert.ok(cappedItem, 'capped group must still be listed');
    assert.equal(
      (cappedItem.upcomingSlots ?? []).length,
      0,
      'a 12-id cap must not find the 13th member session — otherwise this test proves nothing',
    );
  } finally {
    await cleanupGroup(prisma, seeded);
  }
});

after(async () => {
  if (!standUrl) return;
  const { disconnectPrisma } = await import('@daibilet/db');
  await disconnectPrisma().catch(() => undefined);
});
