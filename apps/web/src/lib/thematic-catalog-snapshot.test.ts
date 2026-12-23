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
 * Incident 2026-12-22 and DOT / independent QA (2026-12-22, 2026-12-23): an
 * incomplete DTO must never be accepted as a successful empty catalog, and a
 * multi-page snapshot must be one catalog generation (`catalogRevision` from
 * the API), not a wall-clock window.
 */

const GEN = '2026-12-22T00:00:00.000Z';
const REVISION = '3:1766400000000';
const OTHER_REVISION = '3:1766400001000';
const NOW = Date.parse('2026-12-23T00:00:00.000Z');

function items(prefix: string, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    title: `Event ${prefix} ${index}`,
    startsAt: '2026-12-26T12:00:00.000Z',
  }));
}

function page(over: Record<string, unknown> = {}) {
  return {
    items: [],
    total: 0,
    limit: 200,
    offset: 0,
    generatedAt: GEN,
    catalogRevision: REVISION,
    ...over,
  };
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
  const broken = page({ items: [], total: 5 });
  assert.equal(isUsableCatalogPage(broken), false);
  const classified = classifyCatalogPage(broken, { offset: 0 });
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

test('QA: id-only cards and rows without a start are not real catalog items', () => {
  const idOnly = classifyCatalogPage(page({ items: [{ id: 'evt-1' }], total: 1 }), { offset: 0 });
  assert.equal(idOnly.ok ? '' : idOnly.problem, 'item-title-missing');

  const noTitle = classifyCatalogPage(page({ items: [{ id: 'evt-1', title: '   ', startsAt: GEN }], total: 1 }), { offset: 0 });
  assert.equal(noTitle.ok ? '' : noTitle.problem, 'item-title-missing');

  const noStart = classifyCatalogPage(page({ items: [{ id: 'evt-1', title: 'Event' }], total: 1 }), { offset: 0 });
  assert.equal(noStart.ok ? '' : noStart.problem, 'item-starts-at-invalid');

  const badStart = classifyCatalogPage(page({ items: [{ id: 'evt-1', title: 'Event', startsAt: 'soon' }], total: 1 }), { offset: 0 });
  assert.equal(badStart.ok ? '' : badStart.problem, 'item-starts-at-invalid');

  const goodRow = classifyCatalogPage(page({ items: items('ok', 1), total: 1 }), { offset: 0 });
  assert.equal(goodRow.ok, true);
});

test('QA: an open-date row (hop-on-hop-off) legitimately has no startsAt and stays valid', () => {
  // Real production family-kids row (2026-12-23): kind OPEN_DATE,
  // sourceStatus open_date, startsAt "". The strict snapshot must accept it,
  // otherwise the whole family-kids snapshot is rejected after web deploy.
  const openDateRow = {
    id: 'evt-open-date-1',
    title: 'ЭКСКУРСИЯ НА ДВУХЭТАЖНОМ АВТОБУСЕ ПО СИСТЕМЕ "HOP ON - HOP OFF" Г. САНКТ-ПЕТЕРБУРГ',
    startsAt: '',
    kind: 'OPEN_DATE',
    sourceStatus: 'open_date',
    upcomingSlots: [],
  };
  const accepted = classifyCatalogPage(page({ items: [openDateRow], total: 1 }), { offset: 0 });
  assert.equal(accepted.ok, true);
  const snapshot = buildThematicCatalogSnapshot<{ id: string }>({
    landingSlug: 'family-kids',
    first: page({ items: [openDateRow], total: 1 }),
  });
  assert.equal(snapshot.events.length, 1);

  // Missing startsAt with an explicit open-date kind or sourceStatus is valid too.
  for (const openDate of [
    { id: 'o1', title: 'Open date kind', kind: 'OPEN_DATE' },
    { id: 'o2', title: 'Open date status', sourceStatus: 'open_date' },
  ]) {
    const verdict = classifyCatalogPage(page({ items: [openDate], total: 1 }), { offset: 0 });
    assert.equal(verdict.ok, true, JSON.stringify(openDate));
  }

  // A non-empty startsAt of an open-date row must still be a real timestamp.
  const garbageStart = classifyCatalogPage(
    page({ items: [{ ...openDateRow, startsAt: 'soon' }], total: 1 }),
    { offset: 0 },
  );
  assert.equal(garbageStart.ok ? '' : garbageStart.problem, 'item-starts-at-invalid');

  // The exception is limited to open-date rows: a regular row still needs a start.
  const regularRow = classifyCatalogPage(
    page({ items: [{ id: 'r1', title: 'Regular', startsAt: '', kind: 'SESSION', sourceStatus: 'active' }], total: 1 }),
    { offset: 0 },
  );
  assert.equal(regularRow.ok ? '' : regularRow.problem, 'item-starts-at-invalid');
});

test('QA 2026-12-23: OPEN_DATE stays legal without startsAt but rejects non-empty garbage', () => {
  const openDate = { id: 'od-1', title: 'Open date row', kind: 'OPEN_DATE', sourceStatus: 'open_date' };
  // Legal: missing, null and empty string.
  for (const startsAt of [undefined, null, '', '   ']) {
    const row = startsAt === undefined ? openDate : { ...openDate, startsAt };
    const verdict = classifyCatalogPage(page({ items: [row], total: 1 }), { offset: 0 });
    assert.equal(verdict.ok, true, `startsAt=${JSON.stringify(startsAt)}`);
  }
  // Non-empty garbage is rejected even for OPEN_DATE rows.
  for (const startsAt of [
    'soon',
    '2026-02-30T12:00:00.000Z',
    '2026-13-01T12:00:00.000Z',
    '2026-12-26T25:00:00.000Z',
    '2026-12-26T12:00:00.000Zjunk',
    '2026-12-26T12:00:00',
    '2026-12-26',
    123,
    false,
    {},
  ]) {
    const verdict = classifyCatalogPage(
      page({ items: [{ ...openDate, startsAt }], total: 1 }),
      { offset: 0 },
    );
    assert.equal(verdict.ok ? '' : verdict.problem, 'item-starts-at-invalid', `startsAt=${JSON.stringify(startsAt)}`);
  }
  // Valid ISO values are still accepted (Z and explicit offsets).
  for (const startsAt of ['2026-12-26T12:00:00.000Z', '2026-12-26T15:00:00+03:00', '2026-12-26T12:00:00Z']) {
    const verdict = classifyCatalogPage(page({ items: [{ ...openDate, startsAt }], total: 1 }), { offset: 0 });
    assert.equal(verdict.ok, true, startsAt);
  }
});

test('QA 2026-12-23: generatedAt is strict ISO with real calendar values', () => {
  for (const generatedAt of [
    'garbage',
    '2026-02-30T00:00:00.000Z',
    '2026-12-22T00:00:00.000Zjunk',
    '2026-12-22T00:00:00',
    '2026-12-22T24:00:00.000Z',
  ]) {
    const classified = classifyCatalogPage(page({ generatedAt }), { offset: 0, now: NOW });
    assert.equal(classified.ok ? '' : classified.problem, 'generated-at-invalid', generatedAt);
  }
  assert.equal(
    classifyCatalogPage(page({ generatedAt: '2026-12-22T03:00:00+03:00' }), { offset: 0, now: NOW }).ok,
    true,
  );
});

test('clock rollover: New Year midnight timestamp stays inside the skew tolerance', () => {
  const justBeforeMidnight = page({ generatedAt: '2026-12-31T23:59:59.500Z' });
  assert.equal(
    classifyCatalogPage(justBeforeMidnight, { offset: 0, now: Date.parse('2027-01-01T00:00:00.000Z') }).ok,
    true,
  );
  const tooFarAhead = page({ generatedAt: '2027-01-01T00:01:01.000Z' });
  assert.equal(
    classifyCatalogPage(tooFarAhead, { offset: 0, now: Date.parse('2027-01-01T00:00:00.000Z') }).ok,
    false,
  );
});

test('three families: new-year / concerts-genre / family-kids real-shape totals are accepted', () => {
  const families = [
    { slug: 'new-year', total: 549, pages: 3 },
    { slug: 'concerts-genre', total: 1748, pages: 9 },
    { slug: 'family-kids', total: 250, pages: 2 },
  ] as const;
  for (const family of families) {
    const first = page({ items: items('f', 200), total: family.total, catalogRevision: `3:${family.total}` });
    const rest = [];
    for (let index = 1; index < family.pages; index += 1) {
      const offset = index * 200;
      const count = Math.min(200, family.total - offset);
      rest.push(page({
        items: items(`f${index}`, count),
        total: family.total,
        offset,
        generatedAt: `2026-12-22T00:00:0${index}.000Z`,
        catalogRevision: `3:${family.total}`,
      }));
    }
    if (family.slug === 'family-kids') {
      rest[0] = page({
        ...rest[0],
        items: [...items('f1-open', 49), {
          id: 'hop-on-hop-off',
          title: 'Экскурсия HOP ON - HOP OFF',
          startsAt: '',
          kind: 'OPEN_DATE',
          sourceStatus: 'open_date',
        }],
      });
    }
    const snapshot = buildThematicCatalogSnapshot<{ id: string }>({
      landingSlug: family.slug,
      first,
      rest,
    });
    assert.equal(snapshot.total, family.total, family.slug);
    assert.equal(snapshot.events.length, family.total, family.slug);
    assert.equal(new Set(snapshot.events.map((event) => event.id)).size, family.total, family.slug);
  }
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

test('QA: two pages of different catalog generations are rejected even one second apart', () => {
  const first = page({ items: items('p1', 200), total: 450 });
  const nextCut = page({
    items: items('p2', 200),
    total: 450,
    offset: 200,
    generatedAt: '2026-12-22T00:00:01.000Z',
    catalogRevision: OTHER_REVISION,
  });
  const last = page({ items: items('p3', 50), total: 450, offset: 400 });
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'concerts-genre', first, rest: [nextCut, last] }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.problem === 'generation-mismatch',
  );
});

test('a healthy catalog of one generation with per-response timestamps is accepted', () => {
  // Production API check 2026-12-23: page 0 at 07:29:44.600Z, page 1 at 07:29:44.868Z,
  // same catalogRevision for every page.
  const first = page({ items: items('p1', 200), total: 450 });
  const rest = [
    page({ items: items('p2', 200), total: 450, offset: 200, generatedAt: '2026-12-22T00:00:00.868Z' }),
    page({ items: items('p3', 50), total: 450, offset: 400, generatedAt: '2026-12-22T00:00:01.100Z' }),
  ];
  const snapshot = buildThematicCatalogSnapshot<{ id: string }>({ landingSlug: 'concerts-genre', first, rest });
  assert.equal(snapshot.events.length, 450);
  assert.equal(snapshot.generatedAt, GEN);
});

test('QA: catalog revision is required by the contract', () => {
  const withoutRevision = { items: [], total: 0, limit: 200, offset: 0, generatedAt: GEN };
  const classified = classifyCatalogPage(withoutRevision, { offset: 0 });
  assert.equal(classified.ok ? '' : classified.problem, 'catalog-revision-missing');
  assert.throws(
    () => buildThematicCatalogSnapshot({ landingSlug: 'new-year', first: withoutRevision }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.problem === 'catalog-revision-missing',
  );
});

test('QA: a timestamp far in the future is rejected', () => {
  const future = page({ generatedAt: '2099-01-01T00:00:00.000Z' });
  const classified = classifyCatalogPage(future, { offset: 0, now: NOW });
  assert.equal(classified.ok ? '' : classified.problem, 'generated-at-future');
  // Small clock skew is tolerated (the API stamps the response, the browser clock may lag).
  const slightlyAhead = page({ generatedAt: '2026-12-23T00:00:30.000Z' });
  assert.equal(classifyCatalogPage(slightlyAhead, { offset: 0, now: NOW }).ok, true);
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

test('QA: a missing offset is rejected — it cannot prove which slice the page is', () => {
  const withoutOffset = { items: [], total: 0, limit: 200, generatedAt: GEN, catalogRevision: REVISION };
  const classified = classifyCatalogPage(withoutOffset, { offset: 0 });
  assert.equal(classified.ok ? '' : classified.problem, 'offset-missing');
});

test('DOT: duplicated rows between pages are rejected', () => {
  const first = page({ items: items('p1', 200), total: 450 });
  const duplicates = page({
    items: [...items('p2', 199), { id: 'p1-0', title: 'Twin', startsAt: '2026-12-26T12:00:00.000Z' }],
    total: 450,
    offset: 200,
  });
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
        readCachedPage: async () => page({ items: [], total: 5 }),
        readFreshPage: async () => {
          freshCalls += 1;
          return page({ items: [], total: 5 });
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

test('QA: a fresh pass from another catalog generation is rejected instead of mixing pages', async () => {
  await assert.rejects(
    () =>
      loadThematicCatalogSnapshot({
        landingSlug: 'concerts-genre',
        readCachedPage: async () => null,
        readFreshPage: async (offset) => {
          if (offset === 0) return okFirstPage();
          if (offset === 200) return page({ items: items('p2', 200), total: 450, offset: 200, catalogRevision: OTHER_REVISION });
          return okRestPages()[1];
        },
      }),
    (error: unknown) => error instanceof ThematicCatalogSnapshotError && error.problem === 'generation-mismatch',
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
