import assert from 'node:assert/strict';
import test from 'node:test';

import { deriveNewYearPreviewData } from '../../app/new-year-ux-preview/preview-index.ts';
import type { NewYearPreviewIndex } from '../../app/new-year-ux-preview/preview-index.ts';
import {
  isFilterablePreviewCity,
  isThematicRegionalCenter,
  pickThematicCityRepresentative,
} from '../../app/new-year-ux-preview/preview-geo.ts';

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

test('fallback: a group without the city itself still uses the explicit regional-center rule', () => {
  // Only the grouped suburb is present in the index; the facet name is a
  // regional center, so the city remains a separate filterable destination.
  const index = makeIndex([
    event({ id: 'pushkin-only', city: 'Пушкин', region: 'Санкт-Петербург', regionCenter: false }),
    event({ id: 'msk-1', city: 'Москва', region: null, regionCenter: true }),
  ]);
  const data = deriveNewYearPreviewData(index, NATIONAL_FILTERS, 30);
  const spb = data.facets.cities.find((item) => item.name === 'Санкт-Петербург');
  assert.ok(spb);
  assert.equal(spb?.filterable, true);
  assert.equal(spb?.count, 1);
});

test('representative: exact city first, then explicit regional-center member, then any group member', () => {
  const groupWithoutCity = [
    { city: 'Пушкин', regionCenter: false, tag: 'suburb' },
    { city: 'Пушкин', regionCenter: true, tag: 'center-flagged' },
  ];
  assert.equal(pickThematicCityRepresentative(groupWithoutCity, 'Санкт-Петербург')?.tag, 'center-flagged');

  const groupWithCity = [
    { city: 'Пушкин', regionCenter: true, tag: 'center-flagged' },
    { city: 'Санкт-Петербург', regionCenter: false, tag: 'exact-city' },
  ];
  assert.equal(pickThematicCityRepresentative(groupWithCity, 'Санкт-Петербург')?.tag, 'exact-city');

  const fallback = [{ city: 'Пушкин', regionCenter: false, tag: 'only-member' }];
  assert.equal(pickThematicCityRepresentative(fallback, 'Санкт-Петербург')?.tag, 'only-member');
});

test('shared filterable rule: regional centers stay standalone, small cities fold into region', () => {
  assert.equal(isThematicRegionalCenter('Москва'), true);
  assert.equal(isThematicRegionalCenter('Санкт-Петербург'), true);
  assert.equal(isThematicRegionalCenter('Казань'), true);
  assert.equal(isThematicRegionalCenter('Химки'), false);
  assert.equal(isThematicRegionalCenter('Анадырь'), false); // region-grouped

  assert.equal(isFilterablePreviewCity('Санкт-Петербург'), true);
  assert.equal(isFilterablePreviewCity('Москва'), true);
  assert.equal(isFilterablePreviewCity('Казань'), true);
  assert.equal(isFilterablePreviewCity('Химки'), false);
  assert.equal(isFilterablePreviewCity('Выборг'), false);
  // New small towns without a region mapping are not standalone chips either.
  assert.equal(isFilterablePreviewCity('Гусев'), false);
  assert.equal(isFilterablePreviewCity('Кстово'), false);
  assert.equal(isFilterablePreviewCity('Шерегеш'), false);
});

test('new small towns without a region mapping do not become separate Hero chips', () => {
  const index = makeIndex([
    event({ id: 'gusev-1', city: 'Гусев', region: null, regionCenter: false }),
    event({ id: 'kstovo-1', city: 'Кстово', region: null, regionCenter: false }),
    event({ id: 'balahna-1', city: 'Балахна', region: null, regionCenter: false }),
    event({ id: 'birobidzhan-1', city: 'Биробиджан', region: null, regionCenter: true }),
    event({ id: 'msk-1', city: 'Москва', region: null, regionCenter: true }),
  ]);
  const data = deriveNewYearPreviewData(index, NATIONAL_FILTERS, 30);
  const heroCities = data.facets.cities
    .filter((item) => item.name && item.name !== 'Вся Россия' && item.filterable !== false)
    .map((item) => item.name);
  assert.equal(heroCities.includes('Гусев'), false);
  assert.equal(heroCities.includes('Кстово'), false);
  assert.equal(heroCities.includes('Балахна'), false);
  // Regional centers without a region mapping stay as chips (concerts landing case).
  assert.ok(heroCities.includes('Биробиджан'));
  assert.ok(heroCities.includes('Москва'));
  assert.equal(isThematicRegionalCenter('Мурманск'), true);
  assert.equal(isThematicRegionalCenter('Биробиджан'), true);
  assert.equal(isThematicRegionalCenter('Нальчик'), true);

  // Their events stay reachable through the "Вся Россия" list.
  assert.equal(data.total, 5);
  const allRussia = data.facets.cities.find((item) => item.name === 'Вся Россия');
  assert.equal(allRussia?.count, 5);
});

test('СПб filterable does not depend on the order of events inside the normalized group', () => {
  const city = event({ id: 'spb-1', city: 'Санкт-Петербург', region: null, regionCenter: true });
  const suburb = event({ id: 'pushkin-1', city: 'Пушкин', region: 'Санкт-Петербург', regionCenter: false });
  const a = deriveNewYearPreviewData(makeIndex([suburb, city]), NATIONAL_FILTERS, 30);
  const b = deriveNewYearPreviewData(makeIndex([city, suburb]), NATIONAL_FILTERS, 30);
  const pick = (data: ReturnType<typeof deriveNewYearPreviewData>) =>
    data.facets.cities.find((item) => item.name === 'Санкт-Петербург');
  assert.equal(pick(a)?.filterable, true);
  assert.equal(pick(b)?.filterable, true);
  assert.equal(pick(a)?.count, pick(b)?.count);
});

