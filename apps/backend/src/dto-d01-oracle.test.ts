/**
 * D01 stage 2 — parity against the REAL R2 pipeline, not its port.
 *
 * The oracle is `buildPublicCatalogDtoFromSessions` (public-catalog.dto.ts),
 * the same function the R2 request path uses. The subject is the D01 listing
 * projection built from the same rows.
 *
 * Regression origin: owner review of b5215af72 found three counterexamples on
 * the D01 port oracle (fifth tag, fifth subcategory, search by it) and the
 * groupEventIds cap breaking slot hydration. The cap is gone from the stored
 * row; bounds live only in the published card.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPublicCatalogDtoFromSessions } from './public-catalog.dto.js';
import type { PublicSessionDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = path.join(here, '../../../experiments/dto-d01/fixtures/golden-v3-snapshot.json');

interface Snapshot {
  version: number;
  sessions: PublicSessionDto[];
}

interface ProjectionModule {
  toListingRow: (row: PublicSessionDto) => PublicSessionDto;
  toGroupMembership: (row: PublicSessionDto) => { eventIds: string[] };
  CARD_OUTPUT_LIMITS: { groupEventIds: number };
}

const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')) as Snapshot;
const rows = snapshot.sessions;
const projections = (await import(
  new URL('../../../experiments/dto-d01/lib/projections.mjs', import.meta.url).href
)) as ProjectionModule;
const listingRows = rows.map((row) => projections.toListingRow(row));

function normalize(payload: unknown): string {
  return JSON.stringify({ ...(payload as Record<string, unknown>), generatedAt: undefined });
}

const first = rows.find((row) => (row.tags?.length ?? 0) >= 5 && (row.subcategories?.length ?? 0) >= 5);
assert.ok(first, 'golden snapshot must carry a row with five tags and five subcategories');
const fifthTag = first.tags[4];
const fifthSubcategory = first.subcategories![4];

const QUERIES: Array<{ name: string; query: PublicCatalogQuery }> = [
  { name: 'national_time', query: { sort: 'time', limit: 24, offset: 0 } as PublicCatalogQuery },
  { name: 'national_popular', query: { sort: 'popular', limit: 24, offset: 0 } as PublicCatalogQuery },
  { name: 'national_price', query: { sort: 'price', limit: 24, offset: 0 } as PublicCatalogQuery },
  { name: 'fifth_tag', query: { sort: 'time', tag: fifthTag, limit: 24, offset: 0 } as PublicCatalogQuery },
  {
    name: 'fifth_subcategory_filter',
    query: { sort: 'time', category: fifthSubcategory, limit: 24, offset: 0 } as PublicCatalogQuery,
  },
  {
    name: 'fifth_subcategory_search',
    query: { sort: 'time', q: fifthSubcategory, limit: 24, offset: 0 } as PublicCatalogQuery,
  },
  { name: 'price_range', query: { sort: 'price', minPrice: 500, maxPrice: 4000, limit: 24, offset: 0 } as PublicCatalogQuery },
  { name: 'age_limit', query: { sort: 'time', ageMax: 12, limit: 24, offset: 0 } as PublicCatalogQuery },
  { name: 'unknown_city', query: { sort: 'time', city: 'unknown-city', limit: 24, offset: 0 } as PublicCatalogQuery },
];

test('D01 listing projection is byte-identical to the real R2 pipeline', async () => {
  for (const { name, query } of QUERIES) {
    const options = { hydrateSlotsFromDb: false };
    const oracle = await buildPublicCatalogDtoFromSessions(rows, query, options);
    const projected = await buildPublicCatalogDtoFromSessions(listingRows, query, options);
    assert.equal(normalize(projected), normalize(oracle), `payload differs for ${name}`);
  }
});

test('R2 sees the same group membership on the projection as on the full rows', async () => {
  const oracleMembership: number[] = [];
  const projectedMembership: number[] = [];
  const makeHydrator = (bucket: number[]) => async (sessions: PublicSessionDto[]) => {
    for (const session of sessions) bucket.push(session.groupEventIds?.length ?? 1);
    return sessions;
  };
  const query = { sort: 'time', limit: 24, offset: 0 } as PublicCatalogQuery;
  await buildPublicCatalogDtoFromSessions(rows, query, {
    hydrateSlotsFromDb: false,
    hydrateSlots: makeHydrator(oracleMembership),
  });
  await buildPublicCatalogDtoFromSessions(listingRows, query, {
    hydrateSlotsFromDb: false,
    hydrateSlots: makeHydrator(projectedMembership),
  });
  // The hook must actually run: an uncalled hook would make this test vacuous,
  // which is exactly the gap the owner flagged. Fail loudly instead of passing.
  assert.ok(oracleMembership.length > 0, 'hydrateSlots hook was never called for the oracle arm');
  assert.equal(projectedMembership.length, oracleMembership.length, 'hook call count differs between arms');
  assert.deepEqual(projectedMembership, oracleMembership, 'projection changed the membership R2 hydrates with');
});

test('heavy group keeps every member id in the stored row and in the membership document', () => {
  const heavy = rows.reduce((best, row) =>
    (row.groupEventIds?.length ?? 0) > (best.groupEventIds?.length ?? 0) ? row : best,
  );
  const projected = projections.toListingRow(heavy);
  assert.equal(projected.groupEventIds?.length, heavy.groupEventIds?.length);
  assert.ok((heavy.groupEventIds?.length ?? 0) > projections.CARD_OUTPUT_LIMITS.groupEventIds);
  assert.deepEqual(projections.toGroupMembership(heavy).eventIds, heavy.groupEventIds);
});
