import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildThematicCatalogSnapshot,
  isUsableCatalogPage,
  loadThematicCatalogSnapshot,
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

test('retry really bypasses the cache: a cached null/{} page is re-read via readFreshPage, never re-read from the cache', async () => {
  const calls: Array<{ reader: 'cached' | 'fresh'; offset: number }> = [];
  const loaded = await loadThematicCatalogSnapshot<{ id: string }>({
    landingSlug: 'new-year',
    readCachedPage: async (offset) => {
      calls.push({ reader: 'cached', offset });
      return null;
    },
    readFreshPage: async (offset) => {
      calls.push({ reader: 'fresh', offset });
      return { items: [{ id: 'a' }], total: 1, limit: 200, generatedAt: '2026-12-22T00:00:00.000Z' };
    },
  });
  assert.deepEqual(calls, [{ reader: 'cached', offset: 0 }, { reader: 'fresh', offset: 0 }]);
  assert.equal(loaded.total, 1);
  assert.equal(loaded.events.length, 1);
  assert.equal(loaded.usedFreshRetry, true);
  assert.deepEqual(loaded.freshRetryOffsets, [0]);
});

test('retry bypasses the cache when the cached reader throws ThematicCatalogSnapshotError', async () => {
  const calls: string[] = [];
  const loaded = await loadThematicCatalogSnapshot<{ id: string }>({
    landingSlug: 'new-year',
    readCachedPage: async () => {
      calls.push('cached');
      throw new ThematicCatalogSnapshotError('new-year', 0);
    },
    readFreshPage: async () => {
      calls.push('fresh');
      return { items: [{ id: 'a' }], total: 1, limit: 200, generatedAt: '2026-12-22T00:00:00.000Z' };
    },
  });
  assert.deepEqual(calls, ['cached', 'fresh']);
  assert.equal(loaded.usedFreshRetry, true);
  assert.equal(loaded.total, 1);
});

test('no fresh retry when the cached page is usable', async () => {
  let freshCalls = 0;
  const loaded = await loadThematicCatalogSnapshot<{ id: string }>({
    landingSlug: 'new-year',
    readCachedPage: async () => ({ items: [{ id: 'a' }], total: 1, limit: 200, generatedAt: '2026-12-22T00:00:00.000Z' }),
    readFreshPage: async () => {
      freshCalls += 1;
      return null;
    },
  });
  assert.equal(freshCalls, 0);
  assert.equal(loaded.usedFreshRetry, false);
  assert.deepEqual(loaded.freshRetryOffsets, []);
});

test('fresh retry is per offset and still throws when the fresh page is unusable too', async () => {
  const freshOffsets: number[] = [];
  const okFirst = { items: [{ id: 'a' }], total: 450, limit: 200, generatedAt: '2026-12-22T00:00:00.000Z' };
  const okRest = { items: [{ id: 'b' }], total: 450, limit: 200 };
  const loaded = await loadThematicCatalogSnapshot<{ id: string }>({
    landingSlug: 'concerts-genre',
    readCachedPage: async (offset) => (offset === 0 ? okFirst : offset === 200 ? null : okRest),
    readFreshPage: async (offset) => {
      freshOffsets.push(offset);
      return okRest;
    },
  });
  assert.deepEqual(freshOffsets, [200]);
  assert.deepEqual(loaded.freshRetryOffsets, [200]);
  assert.equal(loaded.events.length, 3);

  await assert.rejects(
    () =>
      loadThematicCatalogSnapshot({
        landingSlug: 'family-kids',
        readCachedPage: async () => null,
        readFreshPage: async () => null,
      }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.landingSlug === 'family-kids',
  );
});

test('allowEmpty (CI fixture) never calls the fresh reader and returns an empty snapshot', async () => {
  let freshCalls = 0;
  const loaded = await loadThematicCatalogSnapshot({
    landingSlug: 'new-year',
    allowEmpty: true,
    readCachedPage: async () => null,
    readFreshPage: async () => {
      freshCalls += 1;
      return null;
    },
  });
  assert.equal(freshCalls, 0);
  assert.deepEqual(loaded, { events: [], total: 0, generatedAt: null, usedFreshRetry: false, freshRetryOffsets: [] });
});

