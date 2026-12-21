import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CITY_HUB_CONFIG,
  cityHeroSeasonMonth,
  isCityHubAfficheBeforeSuburbs,
  isCityHubBlogAfterSuburbs,
  isCityHubSectionHidden,
  resolveCityHeroSeason,
  resolveCityHubConfig,
} from './city-hub-config.ts';

test('resolveCityHubConfig normalizes sankt-peterburg alias', () => {
  const config = resolveCityHubConfig('sankt-peterburg');
  assert.ok(config?.featuredDirections?.length);
  assert.equal(config?.primaryCta?.label, 'Круизы и прогулки');
  assert.equal(config?.highlightSeason?.label, 'Белые ночи');
  assert.ok(config?.featuredDirections?.some((item) => item.id === 'museums'));
  assert.equal(
    config?.featuredDirections?.find((item) => item.id === 'museums')?.landingSlug,
    'exhibitions',
  );
});

test('resolveCityHubConfig returns moscow venuesTopN', () => {
  const config = resolveCityHubConfig('moscow');
  assert.equal(config?.venuesTopN, 12);
  assert.ok(config?.featuredDirections?.some((item) => item.id === 'theatre'));
  assert.equal(config?.highlightSeason?.label, 'День города');
  assert.equal(config?.primaryCta?.target, '/moscow/den-goroda');
  assert.equal(
    config?.featuredDirections?.find((item) => item.id === 'city-day')?.landingSlug,
    'moscow-city-day',
  );
  assert.equal(config?.featuredDirections?.[0]?.id, 'city-day');
  assert.equal(
    config?.featuredDirections?.find((item) => item.id === 'museums')?.landingSlug,
    'moscow-museums',
  );
  const museumIndex = config?.featuredDirections?.findIndex((item) => item.id === 'museums') ?? -1;
  const cityDayIndex = config?.featuredDirections?.findIndex((item) => item.id === 'city-day') ?? -1;
  assert.ok(cityDayIndex >= 0 && museumIndex > cityDayIndex);
});

test('isCityHubSectionHidden respects hideSections', () => {
  const config = resolveCityHubConfig('moscow');
  assert.equal(isCityHubSectionHidden(config, 'directions'), false);
  assert.equal(isCityHubSectionHidden({ hideSections: ['sights'] }, 'sights'), true);
});

test('unknown slug returns null config', () => {
  assert.equal(resolveCityHubConfig('unknown-city-slug-xyz'), null);
});

test('isCityHubBlogAfterSuburbs gates tourist discovery hubs and aliases', () => {
  for (const slug of [
    'perm',
    'kaliningrad',
    'moscow',
    'moskva',
    'saint-petersburg',
    'sankt-peterburg',
    'nizhny-novgorod',
    'nizhniy-novgorod',
    'ekaterinburg',
    'kazan',
    'samara',
    'krasnodar',
    'krasnoyarsk',
    'voronezh',
    'ryazan',
    'ufa',
    'omsk',
    'chelyabinsk',
    'tyumen',
  ]) {
    assert.equal(isCityHubBlogAfterSuburbs(slug), true, slug);
  }
  assert.equal(isCityHubBlogAfterSuburbs(''), false);
  assert.equal(isCityHubAfficheBeforeSuburbs('perm'), true);
  assert.equal(isCityHubAfficheBeforeSuburbs('voronezh'), true);
  assert.equal(isCityHubAfficheBeforeSuburbs('ufa'), true);
  assert.equal(isCityHubAfficheBeforeSuburbs('chelyabinsk'), true);
  assert.equal(isCityHubAfficheBeforeSuburbs('tyumen'), true);
});

test('ekaterinburg hub config has no river featuredDirections', () => {
  const config = resolveCityHubConfig('ekaterinburg');
  assert.ok(config?.featuredDirections?.length);
  assert.equal(
    config?.featuredDirections?.some((item) =>
      ['river-cruises', 'river-party'].includes(String(item.landingSlug || '')),
    ),
    false,
  );
  assert.ok(config?.featuredDirections?.some((item) => item.id === 'standup'));
});

test('city hero hides out-of-season badges in December and keeps their editorial windows', () => {
  const spb = resolveCityHubConfig('sankt-peterburg')?.highlightSeason;
  const moscow = resolveCityHubConfig('moscow')?.highlightSeason;
  assert.ok(spb && moscow);
  assert.equal(resolveCityHeroSeason(spb, 12), undefined);
  assert.equal(resolveCityHeroSeason(moscow, 12), undefined);
  assert.equal(resolveCityHeroSeason(spb, 6), spb);
  assert.equal(resolveCityHeroSeason(moscow, 9), moscow);
  assert.equal(resolveCityHeroSeason(undefined, 12), undefined);
});

test('city hero seasons use the Moscow calendar at UTC month boundaries', () => {
  const thermal = resolveCityHubConfig('tyumen')?.highlightSeason;
  assert.ok(thermal);
  assert.equal(resolveCityHeroSeason(thermal, 12), thermal);
  assert.equal(resolveCityHeroSeason(thermal, 3), thermal);
  assert.equal(cityHeroSeasonMonth(new Date('2027-03-31T20:59:59.999Z')), 3);
  const april = cityHeroSeasonMonth(new Date('2027-03-31T21:00:00.000Z'));
  assert.equal(april, 4);
  assert.equal(resolveCityHeroSeason(thermal, april), undefined);
  const may = cityHeroSeasonMonth(new Date('2027-04-30T21:00:00.000Z'));
  assert.equal(may, 5);
  assert.ok(resolveCityHeroSeason(resolveCityHubConfig('saint-petersburg')?.highlightSeason, may));
});

test('all configured city hero seasons have explicit inclusive month ranges', () => {
  const expectedMonths = {
    'saint-petersburg': [5, 6, 7],
    moscow: [9],
    sochi: [9, 10, 11],
    kazan: [5, 6, 7, 8, 9],
    voronezh: [9],
    penza: [9, 10],
    tver: [9, 10],
    ryazan: [9],
    ufa: [9, 10],
    omsk: [8],
    chelyabinsk: [9],
    tyumen: [1, 2, 3, 11, 12],
    'rostov-na-donu': [9, 10],
    ekaterinburg: [6, 7, 8],
  };
  const configured = Object.entries(CITY_HUB_CONFIG).filter(([, cfg]) => cfg.highlightSeason);
  assert.deepEqual(configured.map(([slug]) => slug).sort(), Object.keys(expectedMonths).sort());
  for (const [slug, expected] of Object.entries(expectedMonths)) {
    const season = CITY_HUB_CONFIG[slug]?.highlightSeason;
    const actual = Array.from({ length: 12 }, (_, i) => i + 1)
      .filter((month) => resolveCityHeroSeason(season, month));
    assert.deepEqual(actual, expected, slug);
  }
});
