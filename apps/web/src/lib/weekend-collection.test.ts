import assert from 'node:assert/strict';
import test from 'node:test';

import { countWeekendOffers, loadWeekendCollection, WEEKEND_FETCH_LIMIT } from '../server/weekend-collection.ts';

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
  assert.ok(calls.some((call) => call.from === '2027-01-01'), 'the next window gets its own buffered range');
});

test('QA: the current window is paginated instead of stopping at one 200-row page', async () => {
  const { getCatalog, calls } = fakeCatalog(buildDataset());
  const collection = await loadWeekendCollection({
    apiCitySlug: 'moskva',
    timeZone: MOSCOW,
    now: NOW,
    getCatalog,
  });
  const currentCalls = calls.filter((call) => call.from === '2026-12-25');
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
