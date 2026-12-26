import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isLandingRegionalCenter,
  listLandingRegionNames,
  normalizeLandingCityKey,
  resolveLandingCityRegion,
} from './landing-city-geo';

test('catalog sync towns fold into their region without manual list edits', () => {
  // Every city that broke the landing chips after the 2026-12-22 sync.
  const expected: Record<string, string> = {
    'Гусев': 'Калининградская область',
    'Кстово': 'Нижегородская область',
    'Сертолово': 'Ленинградская область',
    'Кромы': 'Орловская область',
    'Рогнедино': 'Брянская область',
    'Дмитровск-Орловский': 'Орловская область',
    'Шерегеш': 'Кемеровская область',
    'Балахна': 'Нижегородская область',
    'Клин': 'Московская область',
    'Находка': 'Приморский край',
    'Нерюнгри': 'Республика Саха (Якутия)',
    'Собинка': 'Владимирская область',
    'Янаул': 'Республика Башкортостан',
  };
  for (const [city, region] of Object.entries(expected)) {
    assert.equal(resolveLandingCityRegion(city), region, city);
    assert.equal(isLandingRegionalCenter(city), false, city);
  }
});

test('regional capitals stay city chips and resolve their own region', () => {
  const centers: Record<string, string | null> = {
    'Мурманск': 'Мурманская область',
    'Нальчик': 'Кабардино-Балкарская Республика',
    'Йошкар-Ола': 'Республика Марий Эл',
    'Биробиджан': 'Еврейская автономная область',
    'Ставрополь': 'Ставропольский край',
    'Киров': 'Кировская область',
    'Орёл': 'Орловская область',
    'Ростов-на-Дону': 'Ростовская область',
    'Севастополь': null,
    'Симферополь': 'Республика Крым',
  };
  for (const [city, region] of Object.entries(centers)) {
    assert.equal(isLandingRegionalCenter(city), true, city);
    assert.equal(resolveLandingCityRegion(city), region, city);
  }
});

test('federal cities are standalone chips, not region filters', () => {
  for (const city of ['Москва', 'Санкт-Петербург']) {
    assert.equal(isLandingRegionalCenter(city), true, city);
    assert.equal(resolveLandingCityRegion(city), null, city);
  }
});

test('explicit region suffix, manual override and normalization keep priority', () => {
  assert.equal(resolveLandingCityRegion('Благовещенск (Амурская область)'), 'Амурская область');
  assert.equal(resolveLandingCityRegion('Сочи'), 'Краснодарский край');
  assert.equal(resolveLandingCityRegion('Орёл'), resolveLandingCityRegion('Орел'));
  assert.equal(normalizeLandingCityKey('  Орёл  '), 'орел');
});

test('region-grouped centers and unknown settlements never become city chips', () => {
  assert.equal(isLandingRegionalCenter('Анадырь'), false);
  assert.equal(isLandingRegionalCenter('Салехард'), false);
  assert.equal(resolveLandingCityRegion('Несуществующий Посёлок'), null);
  assert.equal(isLandingRegionalCenter('Несуществующий Посёлок'), false);
});

test('landing region vocabulary covers every gazetteer subject', () => {
  const names = listLandingRegionNames();
  for (const region of ['Мурманская область', 'Кабардино-Балкарская Республика', 'Еврейская автономная область', 'Московская область']) {
    assert.ok(names.includes(region), region);
  }
});
