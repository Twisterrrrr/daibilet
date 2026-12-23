import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildThematicCatalogSnapshot,
  classifyCatalogPage,
  isUsableCatalogPage,
  loadThematicCatalogSnapshot,
  plannedCatalogOffsets,
  ThematicCatalogSnapshotError,
} from './thematic-catalog-snapshot.ts';

/**
 * Incident 2026-12-22 and DOT P0 QA (2026-12-22): an incomplete DTO must never
 * be accepted as a successful empty catalog. Fixtures use the real API shape
 * (`items`, `total`, `limit`, `offset`, `generatedAt`).
 */

const GEN = '2026-12-22T00:00:00.000Z';
/** Same catalog cut, milliseconds later: the real API stamps `generatedAt` per response. */
const GEN_NEXT_PAGE = '2026-12-22T00:00:00.868Z';
/** Another snapshot generation, well outside the 300 s per-page cache window. */
const OTHER_GEN = '2026-12-22T00:15:00.000Z';

function items(prefix: string, count: number) {
  return Array.from({ length: count }, (_, index) => ({ id: `${prefix}-${index}` }));
}

function page(over: Record<string, unknown> = {}) {
  return { items: [], total: 0, limit: 200, offset: 0, generatedAt: GEN, ...over };
}

const validFirstPage = page({ items: items('p1', 2), total: 2 });

test('incident 2026-12-22: a null/empty first page throws instead of producing an empty snapshot', () => {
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

test('a real empty catalog with a valid generatedAt stays a valid empty snapshot', () => {
  const emptyCatalogPage = page();
  assert.equal(isUsableCatalogPage(emptyCatalogPage), true);
  const snapshot = buildThematicCatalogSnapshot({ landingSlug: 'new-year', first: emptyCatalogPage });
  assert.deepEqual(snapshot, { events: [], total: 0, generatedAt: GEN });
});

test('DOT: {items:[], total:5} is an incomplete page, not a valid empty catalog', () => {
  const broken = { items: [], total: 5, limit: 200, offset: 0, generatedAt: GEN };
  assert.equal(isUsableCatalogPage(broken), false);
  const classified = classifyCatalogPage(broken, { offset: 0 });
  assert.equal(classified.ok, false);
  assert.equal(classified.ok ? '' : classified.problem, 'page-shape-mismatch');
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'new-year', first: broken }),
    (error: unknown) =>
      error instanceof ThematicCatalogSnapshotError && error.problem === 'page-shape-mismatch',
  );
});

test('DOT: a garbage generatedAt invalidates the page', () => {
  const broken = page({ generatedAt: 'garbage' });
  const classified = classifyCatalogPage(broken, { offset: 0 });
  assert.equal(classified.ok, false);
  assert.equal(classified.ok ? '' : classified.problem, 'generated-at-invalid');
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'concerts-genre', first: broken }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.problem === 'generated-at-invalid',
  );
});

test('DOT: items null and [null] are rejected with a precise problem', () => {
  const nullItems = classifyCatalogPage(page({ items: null }), { offset: 0 });
  assert.equal(nullItems.ok ? '' : nullItems.problem, 'items-not-array');

  const nullRow = classifyCatalogPage(page({ items: [null], total: 1 }), { offset: 0 });
  assert.equal(nullRow.ok ? '' : nullRow.problem, 'item-invalid');

  const missingId = classifyCatalogPage(page({ items: [{ title: 'no id' }], total: 1 }), { offset: 0 });
  assert.equal(missingId.ok ? '' : missingId.problem, 'item-id-missing');
});

test('DOT: wrong page size is rejected even when total and limit look sane', () => {
  const shortFirst = page({ items: items('p1', 100), total: 450 });
  const classified = classifyCatalogPage(shortFirst, { offset: 0 });
  assert.equal(classified.ok ? '' : classified.problem, 'page-shape-mismatch');

  const fullFirst = page({ items: items('p1', 200), total: 450 });
  const shortSecond = page({ items: items('p2', 10), total: 450, offset: 200 });
  const last = page({ items: items('p3', 50), total: 450, offset: 400 });
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'family-kids', first: fullFirst, rest: [shortSecond, last] }),
    (error: unknown) =>
      error instanceof ThematicCatalogSnapshotError && error.problem === 'page-shape-mismatch' && error.offset === 200,
  );
});

test('DOT: generation mismatch between pages is rejected', () => {
  const first = page({ items: items('p1', 200), total: 450 });
  const drifted = page({ items: items('p2', 200), total: 450, offset: 200, generatedAt: OTHER_GEN });
  const last = page({ items: items('p3', 50), total: 450, offset: 400 });
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'concerts-genre', first, rest: [drifted, last] }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.problem === 'generation-mismatch',
  );
});

test('a healthy catalog whose pages were generated milliseconds apart is accepted', () => {
  // Production API check 2026-12-23: page 0 at 07:29:44.600Z, page 1 at 07:29:44.868Z.
  const first = page({ items: items('p1', 200), total: 450 });
  const rest = [
    page({ items: items('p2', 200), total: 450, offset: 200, generatedAt: GEN_NEXT_PAGE }),
    page({ items: items('p3', 50), total: 450, offset: 400, generatedAt: '2026-12-22T00:00:01.100Z' }),
  ];
  const snapshot = buildThematicCatalogSnapshot<{ id: string }>({ landingSlug: 'concerts-genre', first, rest });
  assert.equal(snapshot.events.length, 450);
  assert.equal(snapshot.generatedAt, GEN);
});

test('QA: pages of one snapshot must stay inside one pass window and be monotonic', () => {
  const first = page({ items: items('p1', 200), total: 450 });
  const last = page({ items: items('p3', 50), total: 450, offset: 400 });

  // Page 1 generated before page 0: not a contiguous pass.
  const older = page({ items: items('p2', 200), total: 450, offset: 200, generatedAt: '2026-12-21T23:59:59.000Z' });
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'concerts-genre', first, rest: [older, last] }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.problem === 'generation-mismatch',
  );

  // Page 1 one minute later: outside the 60 s pass window.
  const late = page({ items: items('p2', 200), total: 450, offset: 200, generatedAt: '2026-12-22T00:01:01.000Z' });
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'concerts-genre', first, rest: [late, last] }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.problem === 'generation-mismatch',
  );
});

test('QA: total null/false/"" and non-numeric API fields are rejected, not read as 0', () => {
  for (const total of [null, false, true, '', '5', undefined, Number.NaN]) {
    const classified = classifyCatalogPage(page({ items: [], total }), { offset: 0 });
    assert.equal(classified.ok, false, `total=${String(total)}`);
    assert.equal(classified.ok ? '' : classified.problem, 'total-invalid', `total=${String(total)}`);
  }
  const limitTrue = classifyCatalogPage(page({ limit: true }), { offset: 0 });
  assert.equal(limitTrue.ok ? '' : limitTrue.problem, 'limit-invalid');
  const limitString = classifyCatalogPage(page({ limit: '200' }), { offset: 0 });
  assert.equal(limitString.ok ? '' : limitString.problem, 'limit-invalid');
  const offsetString = classifyCatalogPage(page({ offset: '0' }), { offset: 0 });
  assert.equal(offsetString.ok ? '' : offsetString.problem, 'offset-mismatch');
});

test('DOT: duplicated rows between pages are rejected', () => {
  const first = page({ items: items('p1', 200), total: 450 });
  const duplicates = page({ items: [...items('p2', 199), { id: 'p1-0' }], total: 450, offset: 200 });
  const last = page({ items: items('p3', 50), total: 450, offset: 400 });
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'concerts-genre', first, rest: [duplicates, last] }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.problem === 'duplicate-item',
  );
});

test('a page offset that does not match the requested offset is rejected', () => {
  const first = page({ items: items('p1', 200), total: 450 });
  const shuffled = page({ items: items('p2', 200), total: 450, offset: 0 });
  const last = page({ items: items('p3', 50), total: 450, offset: 400 });
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'concerts-genre', first, rest: [shuffled, last] }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.problem === 'offset-mismatch',
  );
});

test('valid snapshot combines the first page with the following pages', () => {
  const first = page({ items: items('p1', 200), total: 450 });
  const rest = [
    page({ items: items('p2', 200), total: 450, offset: 200 }),
    page({ items: items('p3', 50), total: 450, offset: 400 }),
  ];
  assert.deepEqual(plannedCatalogOffsets(450, 200), [200, 400]);
  const snapshot = buildThematicCatalogSnapshot<{ id: string }>({ landingSlug: 'concerts-genre', first, rest });
  assert.equal(snapshot.total, 450);
  assert.equal(snapshot.events.length, 450);
  assert.equal(snapshot.generatedAt, GEN);
});

test('a null/empty follow-up page throws with its offset instead of dropping the catalog to zero', () => {
  const first = page({ items: items('p1', 200), total: 450 });
  const rest = [page({ items: items('p2', 200), total: 450, offset: 200 }), null];
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'family-kids', first, rest }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.offset === 400,
  );
});

test('pagination mismatch is rejected outside the CI fixture', () => {
  const first = page({ items: items('p1', 200), total: 450 });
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
  assert.equal(isUsableCatalogPage(page()), true);
  assert.equal(isUsableCatalogPage({ items: [], total: 5 }), false);
  assert.equal(isUsableCatalogPage({ items: [{ id: 'x' }] }), false);
  assert.equal(isUsableCatalogPage({ items: [], total: 0 }), false);
  assert.equal(isUsableCatalogPage({ total: 10 }), false);
  assert.equal(isUsableCatalogPage('nope'), false);
});

const okFirstPage = () => page({ items: items('p1', 200), total: 450 });
const okRestPages = () => [
  page({ items: items('p2', 200), total: 450, offset: 200 }),
  page({ items: items('p3', 50), total: 450, offset: 400 }),
];

test('retry bypasses the cache: a cached null page is re-read via readFreshPage', async () => {
  const calls: Array<{ reader: 'cached' | 'fresh'; offset: number }> = [];
  const loaded = await loadThematicCatalogSnapshot<{ id: string }>({
    landingSlug: 'new-year',
    readCachedPage: async (offset) => {
      calls.push({ reader: 'cached', offset });
      return null;
    },
    readFreshPage: async (offset) => {
      calls.push({ reader: 'fresh', offset });
      return page({ items: items('p1', 2), total: 2 });
    },
  });
  assert.deepEqual(calls, [{ reader: 'cached', offset: 0 }, { reader: 'fresh', offset: 0 }]);
  assert.equal(loaded.total, 2);
  assert.equal(loaded.events.length, 2);
  assert.equal(loaded.usedFreshRetry, true);
  assert.deepEqual(loaded.freshRetryOffsets, [0]);
});

test('DOT: HTTP 503 / malformed JSON from the cached reader is retried, then surfaced as an error, never as an empty catalog', async () => {
  for (const failure of [new Error('Public API /api/public/events failed: HTTP 503'), new SyntaxError('Unexpected token < in JSON')]) {
    await assert.rejects(
      () =>
        loadThematicCatalogSnapshot({
          landingSlug: 'novyj-god',
          readCachedPage: async () => {
            throw failure;
          },
          readFreshPage: async () => {
            throw failure;
          },
        }),
      (error: unknown) =>
        error instanceof ThematicCatalogSnapshotError &&
        error.problem === 'reader-failed' &&
        error.landingSlug === 'novyj-god',
    );
  }
});

test('DOT: a cached incomplete page ({items:[], total:5}) is retried and throws instead of baking zero', async () => {
  let freshCalls = 0;
  await assert.rejects(
    () =>
      loadThematicCatalogSnapshot({
        landingSlug: 'family-kids',
        readCachedPage: async () => ({ items: [], total: 5, limit: 200, offset: 0, generatedAt: GEN }),
        readFreshPage: async () => {
          freshCalls += 1;
          return { items: [], total: 5, limit: 200, offset: 0, generatedAt: GEN };
        },
      }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.problem === 'page-shape-mismatch',
  );
  assert.equal(freshCalls, 1);
});

test('DOT: API recovery after a transient failure produces a full snapshot', async () => {
  let freshCalls = 0;
  const loaded = await loadThematicCatalogSnapshot<{ id: string }>({
    landingSlug: 'concerts-genre',
    readCachedPage: async () => {
      throw new Error('HTTP 503');
    },
    readFreshPage: async (offset) => {
      freshCalls += 1;
      if (offset === 0) return okFirstPage();
      return okRestPages()[offset === 200 ? 0 : 1];
    },
  });
  assert.equal(freshCalls, 3);
  assert.equal(loaded.total, 450);
  assert.equal(loaded.events.length, 450);
  assert.deepEqual(loaded.freshRetryOffsets, [0]);
});

test('no fresh retry when the cached page satisfies the strict contract', async () => {
  let freshCalls = 0;
  const loaded = await loadThematicCatalogSnapshot<{ id: string }>({
    landingSlug: 'new-year',
    readCachedPage: async (offset) => (offset === 0 ? okFirstPage() : okRestPages()[offset === 200 ? 0 : 1]),
    readFreshPage: async () => {
      freshCalls += 1;
      return null;
    },
  });
  assert.equal(freshCalls, 0);
  assert.equal(loaded.usedFreshRetry, false);
  assert.deepEqual(loaded.freshRetryOffsets, []);
});

test('QA: a failed cached page discards the whole cached pass and re-reads every offset fresh', async () => {
  const freshOffsets: number[] = [];
  const rest = okRestPages();
  const loaded = await loadThematicCatalogSnapshot<{ id: string }>({
    landingSlug: 'concerts-genre',
    readCachedPage: async (offset) => (offset === 0 ? okFirstPage() : offset === 200 ? null : rest[1]),
    readFreshPage: async (offset) => {
      freshOffsets.push(offset);
      if (offset === 0) return okFirstPage();
      return rest[offset === 200 ? 0 : 1];
    },
  });
  // Cached page 0 was valid, but the snapshot must not mix cached and fresh cuts:
  // every offset is re-read from the fresh reader.
  assert.deepEqual(freshOffsets, [0, 200, 400]);
  assert.deepEqual(loaded.freshRetryOffsets, [200]);
  assert.equal(loaded.usedFreshRetry, true);
  assert.equal(loaded.events.length, 450);

  await assert.rejects(
    () =>
      loadThematicCatalogSnapshot({
        landingSlug: 'family-kids',
        readCachedPage: async () => null,
        readFreshPage: async () => null,
      }),
    (error: unknown) =>
      error instanceof ThematicCatalogSnapshotError && error.landingSlug === 'family-kids' && error.problem === 'not-an-object',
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

