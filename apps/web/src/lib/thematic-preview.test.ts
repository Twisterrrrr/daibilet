import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveConcertGenres, resolveFamilyFormats } from '../../app/new-year-ux-preview/preview-format';
import { isRegionGroupedPreviewCity, normalizeThematicPreviewCity } from '../../app/new-year-ux-preview/preview-geo';
import { deriveNewYearPreviewData, type NewYearPreviewIndex } from '../../app/new-year-ux-preview/preview-index';
import { InvalidNewYearPreviewQuery, parseThematicPreviewQuery } from './new-year-preview-query';

test('thematic geography folds satellite cities and regional destinations into their parent chips', () => {
  assert.equal(normalizeThematicPreviewCity('Зеленоград'), 'Москва');
  assert.equal(normalizeThematicPreviewCity('Пушкин'), 'Санкт-Петербург');
  assert.equal(isRegionGroupedPreviewCity('Анадырь'), true);
  assert.equal(isRegionGroupedPreviewCity('Салехард'), true);
});

test('concert genres come from catalog taxonomy, not title keywords', () => {
  assert.deepEqual(resolveConcertGenres({ title: 'Jazz Party', catalogCategory: { title: 'Концерты', slug: 'concerts' } }), ['Другие жанры']);
  assert.deepEqual(resolveConcertGenres({ title: 'Большой вечер', catalogCategory: { title: 'Концерты', slug: 'concerts' }, catalogSubcategory: { title: 'Рок', slug: 'rock' } }), ['Рок']);
});

test('family formats and age filters use catalogue fields and sold-out items are excluded by default', () => {
  assert.deepEqual(resolveFamilyFormats({ title: 'Программа', catalogCategory: { title: 'Детские спектакли', slug: 'kids-performances' } }), ['Детские спектакли']);
  const index: NewYearPreviewIndex = {
    theme: 'family-kids',
    total: 2,
    sourceTotal: 2,
    generatedAt: null,
    priceRange: { min: 0, max: 5_000 },
    events: [
      { id: 'available', title: 'Спектакль', city: 'Москва', ageLimit: '6+', vacant: 12, priceFrom: 800, format: 'Детские спектакли', formats: ['Детские спектакли'], searchText: 'спектакль', region: null, regionCenter: true, standaloneCity: false, upcomingSlots: [{ startsAt: '2027-02-01T10:00:00+03:00', dayKey: '2027-02-01' }] },
      { id: 'sold-out', title: 'Шоу', city: 'Москва', ageLimit: '6+', vacant: 0, priceFrom: 900, format: 'Шоу и представления', formats: ['Шоу и представления'], searchText: 'шоу', region: null, regionCenter: true, standaloneCity: false, upcomingSlots: [{ startsAt: '2027-02-01T12:00:00+03:00', dayKey: '2027-02-01', vacant: 0 }] },
    ],
  };
  const result = deriveNewYearPreviewData(index, { ageLimit: '6+' }, 30);
  assert.equal(result.total, 1);
  assert.equal(result.items[0]?.id, 'available');
  assert.equal(result.facets.formats.find((item) => item.name === 'Все форматы')?.count, 1);
});

test('thematic URLs validate age and ignore the retired availability parameter', () => {
  const parsed = parseThematicPreviewQuery(new URLSearchParams('ageLimit=6%2B&available=1'));
  assert.equal(parsed.ageLimit, '6+');
  assert.equal('availableOnly' in parsed, false);
  assert.equal(parsed.lowStock, false);
  assert.equal(parsed.offset, 0);
  assert.throws(() => parseThematicPreviewQuery(new URLSearchParams('ageLimit=2%2B')), InvalidNewYearPreviewQuery);
});

test('city chips stay regional centers only and towns fold into their region facet', () => {
  const event = (id: string, city: string, region: string | null, regionCenter: boolean) => ({
    id, title: id, city, region, regionCenter, standaloneCity: false,
    ageLimit: '6+', vacant: 10, priceFrom: 500, priceTo: 900,
    format: 'Другие жанры', formats: ['Другие жанры'], searchText: id.toLowerCase(),
    upcomingSlots: [{ startsAt: '2027-02-01T10:00:00+03:00', dayKey: '2027-02-01' }],
  });
  const index = {
    theme: 'concerts-genre' as const,
    total: 4,
    sourceTotal: 4,
    generatedAt: null,
    priceRange: { min: 0, max: 5_000 },
    events: [
      event('moscow', 'Москва', null, true),
      event('gusev', 'Гусев', 'Калининградская область', false),
      event('surgut', 'Сургут', 'Ханты-Мансийский автономный округ', false),
      event('simferopol', 'Симферополь', 'Республика Крым', true),
    ],
  };
  const result = deriveNewYearPreviewData(index as unknown as NewYearPreviewIndex, {}, 30);
  const city = (name: string) => result.facets.cities.find((item) => item.name === name);
  assert.equal(city('Москва')?.filterable, true);
  assert.equal(city('Симферополь')?.filterable, true);
  assert.equal(city('Гусев')?.filterable, false);
  assert.equal(city('Гусев')?.region, 'Калининградская область');
  assert.equal(city('Сургут')?.filterable, false);
  const region = (name: string) => result.facets.regions.find((item) => item.name === name);
  assert.equal(region('Калининградская область')?.count, 1);
  assert.equal(region('Ханты-Мансийский автономный округ')?.count, 1);
  // A region whose events are all in its center has no separate region chip.
  assert.equal(region('Республика Крым'), undefined);
});
