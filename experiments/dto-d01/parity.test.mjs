/**
 * D01.5 — parity regression tests.
 *
 *   node --test experiments/dto-d01/parity.test.mjs
 *
 * The oracle is the reference listing pipeline (port of the current read path)
 * run over the FULL snapshot rows. Every assertion compares a projected
 * dataset against that oracle, so a dropped field or a changed bound fails
 * here before any production wiring.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runListingPipeline, toListCard } from './lib/reference-listing.mjs';
import {
  LISTING_REQUIRED,
  LISTING_UNUSED,
  collectionBytes,
  stripUnusedForListing,
  toAggregateRow,
  toDetailRow,
  toGroupMembership,
  toListingRow,
  toScheduleRow,
} from './lib/projections.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const snapshot = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'golden-v3-snapshot.json'), 'utf8'));
const rows = snapshot.sessions;
const listingRows = rows.map((row) => toListingRow(row));
const NOW = Date.parse('2026-12-23T07:30:00.000Z');

const QUERY_MATRIX = [
  { sort: 'time' },
  { sort: 'popular' },
  { sort: 'price' },
  { sort: 'price_desc' },
  { sort: 'departing_soon' },
  { sort: 'time', date: 'weekend' },
  { sort: 'time', date: 'evening' },
  { sort: 'time', date: 'today' },
  { sort: 'time', minPrice: 1000, maxPrice: 5000 },
  { sort: 'time', ageMax: 12 },
  { sort: 'time', q: 'музей' },
  { sort: 'time', city: rows[0].citySlug },
  { sort: 'time', category: rows[0].category },
  { sort: 'time', landing: rows.find((row) => row.landingSlugs?.length)?.landingSlugs[0] },
  { sort: 'time', tag: rows[0].tags[0] },
];

test('listing projection reproduces the full-row listing output for every query', () => {
  for (const query of QUERY_MATRIX) {
    const oracle = runListingPipeline(rows, query, { limit: 12, nowMs: NOW });
    const projected = runListingPipeline(listingRows, query, { limit: 12, nowMs: NOW });
    assert.deepEqual(projected.order, oracle.order, `order mismatch for ${JSON.stringify(query)}`);
    assert.equal(projected.total, oracle.total, `total mismatch for ${JSON.stringify(query)}`);
    assert.deepEqual(projected.facets, oracle.facets, `facets mismatch for ${JSON.stringify(query)}`);
    assert.deepEqual(projected.items, oracle.items, `card mismatch for ${JSON.stringify(query)}`);
  }
});

test('listing projection keeps every field its read path reads', () => {
  for (const [index, row] of rows.entries()) {
    const projected = listingRows[index];
    for (const key of Object.keys(LISTING_REQUIRED)) {
      if (row[key] === undefined) continue;
      assert.notEqual(projected[key], undefined, `row ${row.id} lost required field ${key}`);
    }
    assert.equal(projected.id, row.id);
    assert.equal(projected.slug, row.slug);
    assert.equal(projected.eventPageSlug, row.eventPageSlug);
    assert.equal(projected.eventPageIndexableSlug ?? null, row.eventPageIndexableSlug ?? null);
  }
});

test('fields declared unused really are unused by the listing path', () => {
  const stripped = stripUnusedForListing(rows);
  for (const query of QUERY_MATRIX) {
    const oracle = runListingPipeline(rows, query, { limit: 12, nowMs: NOW });
    const withoutUnused = runListingPipeline(stripped, query, { limit: 12, nowMs: NOW });
    assert.deepEqual(withoutUnused, oracle, `unused-field strip changed output for ${JSON.stringify(query)}`);
  }
  for (const key of Object.keys(LISTING_UNUSED)) {
    assert.equal(listingRows[0][key], undefined, `listing projection still carries ${key}`);
  }
});

test('detail projection keeps editorial text and full group membership', () => {
  for (const [index, row] of rows.entries()) {
    const detail = toDetailRow(row);
    assert.equal(detail.description, row.description, `row ${row.id} lost the editorial body`);
    assert.equal(detail.groupEventIds?.length, row.groupEventIds?.length, `row ${row.id} truncated group membership`);
    const listing = listingRows[index];
    for (const key of Object.keys(listing)) {
      if (listing[key] === undefined) continue;
      assert.notEqual(detail[key], undefined, `detail is missing listing field ${key}`);
    }
  }
});

test('schedule projection preserves physical identity and drops editorial text', () => {
  for (const row of rows) {
    const schedule = toScheduleRow(row);
    assert.equal(schedule.id, row.id);
    assert.equal(schedule.groupKey, row.groupKey);
    assert.deepEqual(schedule.groupEventIds, row.groupEventIds);
    assert.equal(schedule.sessionCount, row.sessionCount);
    assert.equal(schedule.purchaseProvider, row.purchaseProvider);
    assert.equal(schedule.purchaseUrl, row.purchaseUrl);
    assert.equal(schedule.widgetUrl, row.widgetUrl);
    assert.equal(schedule.description, undefined);
    assert.equal(schedule.catalogSubcategory, undefined);
  }
});

test('aggregate projection reproduces conditional facets exactly', () => {
  const aggregateRows = rows.map(toAggregateRow);
  for (const query of QUERY_MATRIX) {
    const oracle = runListingPipeline(rows, query, { limit: 1, nowMs: NOW, includeNoCover: true }).facets;
    const projected = runListingPipeline(aggregateRows, query, {
      limit: 1,
      nowMs: NOW,
      includeNoCover: true,
    }).facets;
    assert.deepEqual(projected, oracle, `facet mismatch for ${JSON.stringify(query)}`);
  }
});

test('SEO, canonical and robotic identity survive every projection unchanged', () => {
  for (const row of rows) {
    for (const projected of [toListingRow(row), toDetailRow(row), toScheduleRow(row)]) {
      assert.equal(projected.slug, row.slug);
      assert.equal(projected.eventPageSlug, row.eventPageSlug);
      assert.equal(projected.eventPagePublishedSlug ?? null, row.eventPagePublishedSlug ?? null);
      assert.equal(projected.eventPageIndexableSlug ?? null, row.eventPageIndexableSlug ?? null);
      assert.equal(projected.kind, row.kind);
      assert.equal(projected.sourceStatus, row.sourceStatus);
    }
  }
});

test('price, availability and CTA fields are identical before and after projection', () => {
  for (const row of rows) {
    const listing = toListingRow(row);
    assert.equal(listing.priceFrom, row.priceFrom);
    assert.equal(listing.priceTo, row.priceTo);
    assert.equal(listing.vacant, row.vacant);
    assert.equal(listing.purchaseReady, row.purchaseReady);
    assert.equal(listing.purchaseMode, row.purchaseMode);
    assert.equal(listing.purchaseProvider, row.purchaseProvider);
    assert.equal(listing.purchaseUrl, row.purchaseUrl);
    assert.equal(listing.widgetUrl, row.widgetUrl);
    assert.equal(listing.deeplinkUrl, row.deeplinkUrl);
  }
});

test('freshness envelope is carried by the projection document and rollback is lossless', () => {
  const projectedDoc = {
    ...snapshot,
    sessions: listingRows,
    indexes: undefined,
    sessionsBytes: collectionBytes(listingRows),
  };
  assert.equal(projectedDoc.builtAt, snapshot.builtAt);
  assert.equal(projectedDoc.expiresAt, snapshot.expiresAt);
  assert.equal(projectedDoc.staleUntil, snapshot.staleUntil);
  assert.ok(projectedDoc.sessionsBytes < collectionBytes(rows), 'projection must be smaller than the full rows');
  // Rollback: the full rows never left the process, so re-deriving is deterministic.
  assert.deepEqual(rows.map(toListingRow), listingRows);
});

test('counterexample: fifth tag filters the same on full row and projection', () => {
  const tag = rows.find((row) => (row.tags?.length ?? 0) >= 5)?.tags[4];
  assert.ok(tag, 'fixture must carry a row with at least five tags');
  const query = { sort: 'time', tag };
  const oracle = runListingPipeline(rows, query, { limit: 24, nowMs: NOW });
  const projected = runListingPipeline(listingRows, query, { limit: 24, nowMs: NOW });
  assert.ok(oracle.total > 0, 'full row must match the fifth tag');
  assert.equal(projected.total, oracle.total, 'projection lost the fifth tag match');
  assert.deepEqual(projected.order, oracle.order);
});

test('counterexample: fifth subcategory filters and searches the same', () => {
  const row = rows.find((candidate) => (candidate.subcategories?.length ?? 0) >= 5);
  const subcategory = row.subcategories[4];
  assert.ok(subcategory, 'fixture must carry a row with at least five subcategories');

  const filtered = { sort: 'time', category: subcategory };
  const oracleFiltered = runListingPipeline(rows, filtered, { limit: 24, nowMs: NOW });
  const projectedFiltered = runListingPipeline(listingRows, filtered, { limit: 24, nowMs: NOW });
  assert.ok(oracleFiltered.total > 0, 'full row must match the fifth subcategory');
  assert.equal(projectedFiltered.total, oracleFiltered.total, 'projection lost the fifth subcategory filter');
  assert.deepEqual(projectedFiltered.order, oracleFiltered.order);

  const searched = { sort: 'time', q: subcategory };
  const oracleSearched = runListingPipeline(rows, searched, { limit: 24, nowMs: NOW });
  const projectedSearched = runListingPipeline(listingRows, searched, { limit: 24, nowMs: NOW });
  assert.ok(oracleSearched.total > 0, 'full row must match the fifth subcategory in search');
  assert.equal(projectedSearched.total, oracleSearched.total, 'projection lost the fifth subcategory in search');
  assert.deepEqual(projectedSearched.order, oracleSearched.order);
});

test('counterexample: heavy group keeps the full membership for slot hydration', () => {
  const heavy = rows.reduce((best, row) => ((row.groupEventIds?.length ?? 0) > (best.groupEventIds?.length ?? 0) ? row : best));
  const projected = toListingRow(heavy);
  assert.equal(
    projected.groupEventIds.length,
    heavy.groupEventIds.length,
    'stored membership must stay complete for hydrateCatalogUpcomingSlots',
  );
  const card = toListCard(projected);
  assert.equal(card.groupEventIds.length, 12, 'only the published card is bounded');
  const membership = toGroupMembership(heavy);
  assert.deepEqual(membership.eventIds, heavy.groupEventIds, 'membership document must carry every id');
  assert.equal(membership.eventCount, heavy.groupedEventsCount);
});

test('stored rows keep the full filter index; only the card is bounded', () => {
  for (const [index, row] of rows.entries()) {
    const projected = listingRows[index];
    assert.equal(projected.tags.length, row.tags.length, `row ${row.id} lost tags`);
    assert.equal(projected.subcategories.length, row.subcategories.length, `row ${row.id} lost subcategories`);
    assert.equal(projected.groupEventIds.length, row.groupEventIds.length, `row ${row.id} lost group members`);
    const card = toListCard(projected);
    assert.ok(card.tags.length <= 4);
    assert.ok((card.subcategories?.length ?? 0) <= 4);
    assert.ok(card.groupEventIds.length <= 12);
    assert.ok(card.upcomingSlots.length <= 4);
  }
});
