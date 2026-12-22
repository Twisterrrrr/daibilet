import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildThematicCatalogSnapshot,
  isUsableCatalogPage,
  plannedCatalogOffsets,
  ThematicCatalogSnapshotError,
} from './thematic-catalog-snapshot.ts';

const validFirstPage = {
  items: [{ id: 'evt-1' }, { id: 'evt-2' }],
  total: 2,
  limit: 200,
  generatedAt: '2026-12-22T00:00:00.000Z',
};

test('incident 2026-12-22: a null/empty first page must throw instead of producing an empty snapshot', () => {
  for (const first of [null, undefined, {}, { items: null }, []]) {
    assert.equal(isUsableCatalogPage(first), false);
    assert.throws(
      () => buildThematicCatalogSnapshot({ landingSlug: 'new-year', first: first as never, rest: [] }),
      (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.landingSlug === 'new-year' && error.offset === 0,
    );
  }
});

test('CI build fixture (allowEmpty) still renders an empty snapshot for a missing API', () => {
  const snapshot = buildThematicCatalogSnapshot({ landingSlug: 'new-year', first: null, rest: [], allowEmpty: true });
  assert.deepEqual(snapshot, { events: [], total: 0, generatedAt: null });
});

test('a real empty catalog with generatedAt stays a valid empty snapshot (season not started)', () => {
  const emptyCatalogPage = { items: [], total: 0, limit: 200, generatedAt: '2026-12-22T00:00:00.000Z' };
  assert.equal(isUsableCatalogPage(emptyCatalogPage), true);
  const snapshot = buildThematicCatalogSnapshot({ landingSlug: 'new-year', first: emptyCatalogPage });
  assert.deepEqual(snapshot, { events: [], total: 0, generatedAt: '2026-12-22T00:00:00.000Z' });
});

test('valid snapshot combines the first page with the following pages', () => {
  const first = { items: [{ id: 'a' }, { id: 'b' }], total: 450, limit: 200, generatedAt: '2026-12-22T00:00:00.000Z' };
  const rest = [
    { items: Array.from({ length: 200 }, (_, i) => ({ id: `p2-${i}` })), total: 450, limit: 200 },
    { items: Array.from({ length: 50 }, (_, i) => ({ id: `p3-${i}` })), total: 450, limit: 200 },
  ];
  assert.deepEqual(plannedCatalogOffsets(450, 200), [200, 400]);
  const snapshot = buildThematicCatalogSnapshot<{ id: string }>({ landingSlug: 'concerts-genre', first, rest });
  assert.equal(snapshot.total, 450);
  assert.equal(snapshot.events.length, 2 + 200 + 50);
  assert.equal(snapshot.generatedAt, '2026-12-22T00:00:00.000Z');
});

test('a null/empty follow-up page throws with its offset instead of dropping the catalog to zero', () => {
  const first = { items: [{ id: 'a' }], total: 450, limit: 200, generatedAt: '2026-12-22T00:00:00.000Z' };
  const rest = [{ items: [{ id: 'p2' }], total: 450, limit: 200 }, null];
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'family-kids', first, rest }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.offset === 400,
  );
  const fixture = buildThematicCatalogSnapshot({ landingSlug: 'family-kids', first, rest, allowEmpty: true });
  assert.equal(fixture.total, 450);
});

test('pagination mismatch is rejected outside the CI fixture', () => {
  const first = { items: [{ id: 'a' }], total: 450, limit: 200, generatedAt: '2026-12-22T00:00:00.000Z' };
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'new-year', first, rest: [] }),
    (error: unknown) =>
      error instanceof ThematicCatalogSnapshotError &&
      error.message.includes('pagination mismatch') &&
      error.landingSlug === 'new-year',
  );
});

test('offsets planned from total and page size', () => {
  assert.deepEqual(plannedCatalogOffsets(0), []);
  assert.deepEqual(plannedCatalogOffsets(200), []);
  assert.deepEqual(plannedCatalogOffsets(201), [200]);
  assert.deepEqual(plannedCatalogOffsets(600), [200, 400]);
  assert.deepEqual(plannedCatalogOffsets(Number.NaN), []);
});

test('usable page detection distinguishes a real API page from a malformed payload', () => {
  assert.equal(isUsableCatalogPage(validFirstPage), true);
  assert.equal(isUsableCatalogPage({ items: [], total: 5 }), true);
  assert.equal(isUsableCatalogPage({ items: [{ id: 'x' }] }), true);
  assert.equal(isUsableCatalogPage({ items: [], total: 0, generatedAt: '2026-12-22T00:00:00Z' }), true);
  assert.equal(isUsableCatalogPage({ items: [], total: 0 }), false);
  assert.equal(isUsableCatalogPage({ total: 10 }), false);
  assert.equal(isUsableCatalogPage('nope'), false);
});
