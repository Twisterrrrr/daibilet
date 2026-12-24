import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { buildWeekendBlockHeading, buildWeekendIntentSeo } from './weekend-seo.ts';
import { resolveWeekendWindows } from './weekend-window.ts';

const WEB_ROOT = path.resolve(__dirname, '../..');

const windows = resolveWeekendWindows(new Date('2026-12-22T10:00:00+03:00'), 'Europe/Moscow');

test('weekend SEO carries the concrete dates for the city and the country', () => {
  const city = buildWeekendIntentSeo({ cityName: 'Москва', window: windows.current });
  assert.match(city.title, /^На выходных в Москве 26-27 декабря: /);
  assert.match(city.title, /\| Дайбилет$/);
  assert.equal(city.h1, 'На выходных в Москве: 26-27 декабря');
  assert.match(city.description, /26-27 декабря/);
  assert.equal(city.title.includes('—'), false);

  const national = buildWeekendIntentSeo({ cityName: null, window: windows.current });
  assert.match(national.title, /^На выходных 26-27 декабря: /);
  assert.equal(national.h1, 'На выходных: 26-27 декабря');
});

test('weekend SEO uses the year when the window crosses into the next year', () => {
  const national = buildWeekendIntentSeo({ cityName: null, window: windows.next });
  assert.match(national.h1, /2-3 января 2027/);
});

test('block headings name the weekend the block shows', () => {
  assert.equal(buildWeekendBlockHeading(windows.current, 'current'), 'Эти выходные: 26-27 декабря');
  assert.equal(buildWeekendBlockHeading(windows.next, 'next'), 'Следующие выходные: 2-3 января 2027');
});

test('weekend intent routes render the two-block view instead of the preset catalog', () => {
  const national = fs.readFileSync(path.join(WEB_ROOT, 'app/podborki/[intent]/page.tsx'), 'utf8');
  const city = fs.readFileSync(path.join(WEB_ROOT, 'app/podborki/[intent]/[city]/page.tsx'), 'utf8');
  for (const source of [national, city]) {
    assert.match(source, /intent\.intent === 'na-vyhodnye'/);
    assert.match(source, /await loadRenderableWeekendCollection\(/);
    assert.match(source, /if \(weekendOffers == null\) throw new Error\('weekend-seo-count-unavailable'\)/);
    assert.match(source, /WeekendCollectionView/);
    assert.match(source, /buildWeekendIntentSeo/);
  }
  // City windows use the city's own time zone.
  assert.match(city, /resolveCityTimeZone\(cityName\)/);
  // URL canon and robots policy stay the existing intent ones.
  assert.match(city, /const path = catalogIntentPath\(intent\.intent, citySlug\)/);
  assert.match(city, /robotsForListingIndexability\(decision\.indexable\)/);
});

test('weekend loader fetches the window day range, not the future-wide weekend preset', () => {
  const loader = fs.readFileSync(path.join(WEB_ROOT, 'src/server/weekend-collection.ts'), 'utf8');
  // QA 2026-12-24: Moscow windows are queried without the ±1-day buffer (it
  // pushed 600 Friday rows ahead of Saturday); other city zones keep padding.
  assert.match(loader, /const pad = input\.timeZone === CATALOG_DAY_FILTER_TIME_ZONE \? 0 : 1;/);
  assert.match(loader, /const from = shiftIsoDay\(input\.window\.startDay, -pad\);/);
  assert.match(loader, /const to = shiftIsoDay\(input\.window\.endDay, pad\);/);
  assert.match(loader, /for \(const window of \[windows\.current, windows\.next\]\)/);
  assert.equal(/date:\s*'weekend'/.test(loader), false);
  assert.match(loader, /sort:\s*'time'/);
});
