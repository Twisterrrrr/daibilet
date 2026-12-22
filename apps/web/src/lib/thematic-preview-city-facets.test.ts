import assert from 'node:assert/strict';
import test from 'node:test';

import { deriveNewYearPreviewData } from '../../app/new-year-ux-preview/preview-index.ts';
import type { NewYearPreviewIndex } from '../../app/new-year-ux-preview/preview-index.ts';

const slot = (dayKey: string, startsAt: string) => ({
  id: `slot-${dayKey}-${startsAt}`,
  startsAt,
  dayKey,
  dateLabel: '',
  timeLabel: '12:00',
  timeZone: 'Europe/Moscow',
  purchaseUrl: null,
  vacant: 10,
});

const event = (overrides: Record<string, unknown>) => ({
  id: String(overrides.id),
  title: String(overrides.id),
  city: overrides.city,
  destination: overrides.city,
  timeZone: 'Europe/Moscow',
  venue: null,
  category: null,
  catalogCategory: null,
  catalogSubcategory: null,
  subcategories: [],
  tags: [],
  tagLabels: [],
  sessionCount: 1,
  startsAt: '2026-12-25T10:00:00.000Z',
  eventPageSlug: undefined,
  eventPageIndexableSlug: undefined,
  slug: String(overrides.id),
  groupKey: String(overrides.id),
  priceFrom: 500,
  priceTo: 500,
  vacant: 10,
  purchaseUrl: null,
  widgetUrl: null,
  purchaseProvider: 'TICKETSCLOUD',
  offerSourceCode: 'TICKETSCLOUD',
  purchaseMode: null,
  purchaseReady: true,
  ageLimit: null,
  upcomingSlots: [slot('2026-12-25', '2026-12-25T10:00:00.000Z')],
  region: overrides.region ?? null,
  regionCenter: overrides.regionCenter ?? false,
  standaloneCity: true,
  format: 'Экскурсии',
  formats: ['Экскурсии'],
  searchText: `${overrides.id} ${overrides.city}`.toLowerCase(),
  ...overrides,
});

function makeIndex(events: unknown[]): NewYearPreviewIndex {
  return {
    events: events as NewYearPreviewIndex['events'],
    total: events.length,
    sourceTotal: events.length,
    generatedAt: '2026-12-22T00:00:00.000Z',
    priceRange: { min: 0, max: 10_000 },
    theme: 'new-year',
  };
}

const NATIONAL_FILTERS = {
  city: 'Вся Россия',
  region: '',
  date: 'all',
  customDate: '',
  dateFrom: '',
  dateTo: '',
  price: 'all',
  priceFrom: null,
  priceTo: null,
  format: 'Все форматы',
  ageLimit: '',
  q: '',
  sort: 'date',
};

test('СПб chip survives compact-index hydration when the normalized group starts with a suburb (Пушкин)', () => {
  const index = makeIndex([
    // The compact index lists the suburb before the city itself: this exact order
    // flipped the client-side СПб facet to filterable=false (Hero chip vanished ~1s
    // after mount on /novyj-god).
    event({ id: 'pushkin-1', city: 'Пушкин', region: 'Санкт-Петербург', regionCenter: false }),
    event({ id: 'spb-1', city: 'Санкт-Петербург', region: null, regionCenter: true }),
    event({ id: 'spb-2', city: 'Санкт-Петербург', region: null, regionCenter: true }),
    event({ id: 'msk-1', city: 'Москва', region: null, regionCenter: true }),
    event({ id: 'kazan-1', city: 'Казань', region: 'Республика Татарстан', regionCenter: true }),
  ]);

  const data = deriveNewYearPreviewData(index, NATIONAL_FILTERS, 30);
  const spb = data.facets.cities.find((item) => item.name === 'Санкт-Петербург');
  assert.ok(spb, 'Санкт-Петербург must be present in city facets');
  assert.equal(spb?.filterable, true, 'СПб facet must stay filterable after index hydration');
  assert.equal(spb?.count, 3, 'count includes the grouped suburb (Пушкин)');

  // Hero chips keep only filterable cities — this is the exact list that lost СПб.
  const heroCities = data.facets.cities
    .filter((item) => item.name && item.name !== 'Вся Россия' && item.filterable !== false)
    .map((item) => item.name);
  assert.ok(heroCities.includes('Санкт-Петербург'));
  assert.ok(heroCities.includes('Москва'));
  assert.ok(heroCities.includes('Казань'));
});

test('non-center mapped suburb stays folded into its region (filterable=false unchanged)', () => {
  const index = makeIndex([
    event({ id: 'himki-1', city: 'Химки', region: 'Московская область', regionCenter: false }),
    event({ id: 'msk-1', city: 'Москва', region: null, regionCenter: true }),
  ]);
  const data = deriveNewYearPreviewData(index, NATIONAL_FILTERS, 30);
  const himki = data.facets.cities.find((item) => item.name === 'Химки');
  assert.ok(himki);
  assert.equal(himki?.filterable, false);
  const heroCities = data.facets.cities
    .filter((item) => item.name && item.name !== 'Вся Россия' && item.filterable !== false)
    .map((item) => item.name);
  assert.equal(heroCities.includes('Химки'), false);
  assert.ok(heroCities.includes('Москва'));
});

test('city facet sample prefers the exact city even when an earlier event shares the normalized group', () => {
  const index = makeIndex([
    event({ id: 'pushkin-1', city: 'Пушкин', region: 'Санкт-Петербург', regionCenter: false }),
    event({ id: 'spb-1', city: 'Санкт-Петербург', region: null, regionCenter: true }),
  ]);
  const data = deriveNewYearPreviewData(index, NATIONAL_FILTERS, 30);
  const spb = data.facets.cities.find((item) => item.name === 'Санкт-Петербург');
  assert.equal(spb?.region, undefined, 'city-level region override stays undefined for СПб');
  assert.equal(spb?.filterable, true);
});
