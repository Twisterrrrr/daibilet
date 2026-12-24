import assert from 'node:assert/strict';
import test from 'node:test';

import {
  countWeekendOffers,
  loadWeekendCollection,
  loadRenderableWeekendCollection,
  resolveWeekendSeoOffers,
  WEEKEND_FETCH_LIMIT,
  weekendRangeHref,
} from '../server/weekend-collection.ts';

/**
 * QA 2026-12-23 (PR-4): the two weekend blocks used to share one buffered
 * 200-row catalog request, so a busy «эти выходные» (Moscow: 412 rows in the
 * range) pushed the following weekend out of the response entirely.
 */

const NOW = new Date('2026-12-24T10:00:00+03:00');
const MOSCOW = 'Europe/Moscow';

function moscowDay(startsAt: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: MOSCOW,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(startsAt));
}

function row(id: string, startsAt: string) {
  return {
    id,
    startsAt,
    title: `Event ${id}`,
    venue: 'Venue',
    venueSlug: 'venue',
    eventPageSlug: `page-${id}`,
    vacant: 10,
    purchaseReady: true,
    purchaseUrl: 'https://widget.example/event',
    upcomingSlots: null,
  };
}

function buildDataset() {
  const current: ReturnType<typeof row>[] = [];
  for (let index = 0; index < 250; index += 1) {
    // 125 on Saturday, 125 on Sunday.
    const day = index < 125 ? '2026-12-26' : '2026-12-27';
    const hour = 10 + (index % 10);
    current.push(row(`cur-${index}`, `${day}T${String(hour).padStart(2, '0')}:00:00+03:00`));
  }
  const next = [
    row('next-0', '2027-01-02T12:00:00+03:00'),
    row('next-1', '2027-01-02T15:00:00+03:00'),
    row('next-2', '2027-01-03T12:00:00+03:00'),
  ];
  return [...current, ...next];
}

function fakeCatalog(dataset: ReturnType<typeof buildDataset>) {
  const calls: Array<{ from?: string; to?: string; page?: string }> = [];
  const getCatalog = async (query: Record<string, unknown>) => {
    calls.push({ from: String(query.from), to: String(query.to), page: String(query.page) });
    const from = String(query.from || '');
    const to = String(query.to || '');
    const limit = Number(query.limit || 50);
    const page = Number(query.page || 1);
    const filtered = dataset.filter((item) => {
      const day = moscowDay(item.startsAt);
      return day >= from && day <= to;
    });
    const start = (page - 1) * limit;
    return {
      items: filtered.slice(start, start + limit),
      total: filtered.length,
      limit,
      offset: start,
      page,
      hasMore: start + limit < filtered.length,
    };
  };
  return { getCatalog: getCatalog as never, calls };
}

test('QA: a busy current weekend no longer truncates the next weekend block', async () => {
  const { getCatalog, calls } = fakeCatalog(buildDataset());
  const collection = await loadWeekendCollection({
    apiCitySlug: 'moskva',
    timeZone: MOSCOW,
    now: NOW,
    getCatalog,
  });
  assert.equal(collection.current.total, 250);
  assert.equal(collection.next.total, 3, 'the next weekend must not be pushed out by the current one');
  assert.equal(collection.next.items.length, 3);
  assert.ok(calls.some((call) => call.from === '2027-01-02'), 'the next window gets its own buffered range');
});

test('QA: the current window is paginated instead of stopping at one 200-row page', async () => {
  const { getCatalog, calls } = fakeCatalog(buildDataset());
  const collection = await loadWeekendCollection({
    apiCitySlug: 'moskva',
    timeZone: MOSCOW,
    now: NOW,
    getCatalog,
  });
  const currentCalls = calls.filter((call) => call.from === '2026-12-26');
  assert.ok(currentCalls.length >= 2, 'page 2 must be requested when the first page is full');
  assert.ok(collection.current.total > WEEKEND_FETCH_LIMIT);
});

test('QA: the SEO count equals the number of events the landing renders', async () => {
  const { getCatalog } = fakeCatalog(buildDataset());
  const offers = await countWeekendOffers({
    apiCitySlug: 'moskva',
    timeZone: MOSCOW,
    now: NOW,
    getCatalog,
  });
  assert.equal(offers, 253);
});

test('QA: a failed catalog read keeps the route valid with empty blocks', async () => {
  const collection = await loadWeekendCollection({
    apiCitySlug: 'moskva',
    timeZone: MOSCOW,
    now: NOW,
    getCatalog: (async () => {
      throw new Error('api down');
    }) as never,
  });
  assert.equal(collection.current.total, 0);
  assert.equal(collection.next.total, 0);
  assert.equal(collection.current.items.length, 0);
});

// ---------------------------------------------------------------------------
// QA 2026-12-24 (PR-4): shared id across padded ranges + transient SEO count
// ---------------------------------------------------------------------------

test('QA: the same row id arriving from both padded ranges keeps the slots of both', async () => {
  const shared = (slots: string[]) => ({
    ...row('shared', '2026-12-25T19:00:00+03:00'),
    upcomingSlots: slots.map((startsAt) => ({ startsAt })),
  });
  const calls: string[] = [];
  const getCatalog = (async (query: Record<string, unknown>) => {
    const from = String(query.from || '');
    calls.push(from);
    const items = from === '2026-12-26'
      ? [shared(['2026-12-25T19:00:00+03:00'])]
      : from === '2027-01-02'
        ? [shared(['2027-01-02T19:00:00+03:00'])]
        : [];
    return { items, total: items.length, limit: 200, offset: 0, page: 1, hasMore: false };
  }) as never;

  const collection = await loadWeekendCollection({
    apiCitySlug: 'moskva',
    timeZone: MOSCOW,
    now: NOW,
    getCatalog,
  });
  assert.ok(calls.includes('2026-12-26') && calls.includes('2027-01-02'));
  assert.equal(collection.current.total, 0, 'Friday 25 Dec is outside the current weekend');
  assert.deepEqual(
    collection.next.items.map((item) => item.id),
    ['shared'],
    'the next-Saturday slot from the second range must not be dropped as a duplicate id',
  );
  assert.equal(collection.next.items[0].startsAt, '2027-01-02T19:00:00+03:00');
  assert.equal(collection.complete, true);
});

test('QA: a transient catalog failure is an unknown count, never a real zero', async () => {
  const collection = await loadWeekendCollection({
    apiCitySlug: 'moskva',
    timeZone: MOSCOW,
    now: NOW,
    getCatalog: (async () => {
      throw new Error('api down');
    }) as never,
  });
  assert.equal(collection.complete, false, 'the page still renders, but the read is marked incomplete');
  await assert.rejects(
    () =>
      countWeekendOffers({
        apiCitySlug: 'moskva',
        timeZone: MOSCOW,
        now: NOW,
        getCatalog: (async () => {
          throw new Error('api down');
        }) as never,
      }),
    /weekend-catalog-incomplete/,
    'metadata must not treat an outage as 0 offers (it would flip robots to noindex)',
  );
});

// ---------------------------------------------------------------------------
// QA 2026-12-24 (PR-4): Friday buffer rows, completeness, city in the link
// ---------------------------------------------------------------------------

test('QA: 600 Friday rows no longer hide Saturday (Moscow is queried without the buffer)', async () => {
  const rows: ReturnType<typeof row>[] = [];
  for (let i = 0; i < 600; i += 1) {
    rows.push(row(`fri-${i}`, `2026-12-25T${String(10 + (i % 10)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00+03:00`));
  }
  for (let i = 0; i < 5; i += 1) {
    rows.push(row(`sat-${i}`, `2026-12-26T12:00:00+03:00`.replace('12:00', `1${i}:00`)));
  }
  const dataset = rows;
  const ranges: Array<{ from: string; to: string }> = [];
  const getCatalog = (async (query: Record<string, unknown>) => {
    const from = String(query.from);
    const to = String(query.to);
    ranges.push({ from, to });
    const limit = Number(query.limit || 50);
    const page = Number(query.page || 1);
    const filtered = dataset.filter((item) => {
      const day = moscowDay(item.startsAt);
      return day >= from && day <= to;
    });
    const start = (page - 1) * limit;
    return { items: filtered.slice(start, start + limit), total: filtered.length, limit, offset: start, page, hasMore: start + limit < filtered.length };
  }) as never;

  const collection = await loadWeekendCollection({
    apiCitySlug: 'moskva',
    timeZone: MOSCOW,
    now: NOW,
    getCatalog,
  });
  const currentRange = ranges[0];
  assert.deepEqual(currentRange, { from: '2026-12-26', to: '2026-12-27' }, 'no Friday buffer for a Moscow window');
  assert.equal(collection.current.total, 5, 'Saturday rows are on page 1, not behind 600 Friday rows');
  assert.equal(collection.complete, true);
});

test('QA: a missing total or a hit page cap is incomplete, never silently complete', async () => {
  const nullTotal = await loadWeekendCollection({
    apiCitySlug: 'moskva',
    timeZone: MOSCOW,
    now: NOW,
    getCatalog: (async () => ({ items: [row('a', '2026-12-26T12:00:00+03:00')], total: null, limit: 200, offset: 0, page: 1, hasMore: false })) as never,
  });
  assert.equal(nullTotal.complete, false, 'a null total cannot prove coverage');

  let pageCalls = 0;
  const capped = await loadWeekendCollection({
    apiCitySlug: 'moskva',
    timeZone: MOSCOW,
    now: NOW,
    getCatalog: (async (query: Record<string, unknown>) => {
      pageCalls += 1;
      const page = Number(query.page || 1);
      const items = Array.from({ length: 200 }, (_, index) => row(`p${page}-${index}`, '2026-12-26T12:00:00+03:00'));
      return { items, total: 1000, limit: 200, offset: (page - 1) * 200, page, hasMore: true };
    }) as never,
  });
  assert.equal(capped.complete, false, '600 of 1000 rows is not a complete read');
  assert.ok(pageCalls >= 3, 'pagination stopped at the cap');
});

test('QA: the «все события» link keeps the city', () => {
  assert.match(weekendRangeHref({ startDay: '2026-12-26', endDay: '2026-12-27' } as never, 'moskva'), /^\/events\?city=moskva&from=2026-12-26&to=2026-12-27$/);
  assert.equal(/city=/.test(weekendRangeHref({ startDay: '2026-12-26', endDay: '2026-12-27' } as never)), false);
});

test('QA: double API failure keeps the count unknown instead of a false zero', async () => {
  const presetOk = await resolveWeekendSeoOffers({
    weekend: async () => {
      throw new Error('weekend read failed');
    },
    preset: async () => 7,
  });
  assert.equal(presetOk, 7, 'an incomplete weekend read falls back to the preset count');

  const doubleFail = await resolveWeekendSeoOffers({
    weekend: async () => {
      throw new Error('weekend read failed');
    },
    preset: async () => {
      throw new Error('preset read failed');
    },
  });
  assert.equal(doubleFail, null, 'unknown count, never a false 0 that flips robots to noindex');
});

test('independent QA: malformed/short/misaligned pages never prove coverage', async () => {
  const r = row('a','2026-12-26T12:00:00+03:00');
  for (const payload of [
    null,
    { items: [], total: -1, limit: 200, offset: 0, hasMore: false },
    { items: [r], total: 0.5, limit: 200, offset: 0, hasMore: false },
    { items: [r], total: 0, limit: 200, offset: 0, hasMore: false },
    { items: null, total: 0, limit: 200, offset: 0, hasMore: false },
    { items: [r], total: 1, limit: 200, offset: 200, hasMore: false },
    { items: [r], total: 1, limit: 50, offset: 0, hasMore: false },
    { items: [r], total: 201, limit: 200, offset: 0, hasMore: true },
    { items: [r,r], total: 2, limit: 200, offset: 0, hasMore: false },
    { items: [r], total: 1, limit: 200, offset: 0, hasMore: true },
    { items: [], total: 0, limit: 200, offset: 0 },
  ]) {
    const input = {timeZone:MOSCOW,now:NOW,getCatalog:(async()=>payload) as never};
    assert.equal((await loadWeekendCollection(input)).complete,false);
    await assert.rejects(()=>loadRenderableWeekendCollection(input), /weekend-catalog-incomplete/);
  }
});
test('independent QA: duplicate/drifting second page never proves coverage', async () => {
  const rows=Array.from({length:200},(_,i)=>row(String(i),'2026-12-26T12:00:00+03:00'));
  for (const second of [
    {items:[rows[0]],total:201,limit:200,offset:200,hasMore:false},
    {items:[row('new','2026-12-26T12:00:00+03:00')],total:202,limit:200,offset:200,hasMore:true},
    {items:[row('new','2026-12-26T12:00:00+03:00')],total:200,limit:200,offset:200,hasMore:false},
  ]) {
    const getCatalog=(async(q:Record<string,unknown>)=>q.page===1
      ? {items:rows,total:201,limit:200,offset:0,hasMore:true}
      : second) as never;
    await assert.rejects(()=>loadRenderableWeekendCollection({timeZone:MOSCOW,now:NOW,getCatalog}),/weekend-catalog-incomplete/);
  }
});
test('independent QA: genuine empty is renderable but dual outage is not', async () => {
  const empty=await loadRenderableWeekendCollection({timeZone:MOSCOW,now:NOW,getCatalog:(async()=>({items:[],total:0,limit:200,offset:0,hasMore:false})) as never});
  assert.equal(empty.complete,true);
  assert.equal(empty.current.total,0);
  await assert.rejects(()=>loadRenderableWeekendCollection({timeZone:MOSCOW,now:NOW,getCatalog:(async()=>{throw new Error('unavailable')}) as never}),/weekend-catalog-incomplete/);
  for(const total of [-1,0.5,NaN,Infinity,null]) {
    assert.equal(await resolveWeekendSeoOffers({weekend:async()=>total as number,preset:async()=>total as number}),null);
  }
});
