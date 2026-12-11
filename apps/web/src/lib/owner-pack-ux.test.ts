import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeBlogFeedCursor, encodeBlogFeedCursor, paginateBlogFeedByCursor } from './blog-cursor.ts';
import { filterBlogFeedByCity, rankBlogFeedByCity, resolveBlogRankCitySlug } from './blog-feed-rank.ts';
import { groupPodborkiByCategory } from './podborki-categories.ts';
import { pickPodborkiFeatured, pickPodborkiRankedList, pickPodborkiTrending } from './podborki-hero.ts';
import { podborkiBentoSpan } from './podborki-bento.ts';
import { filterPodborkiByMood, landingMatchesMood } from './podborki-moods.ts';

test('filterBlogFeedByCity: empty for city without published posts', () => {
  const posts = [
    { slug: 'a', citySlug: 'moscow' },
    { slug: 'b', citySlug: 'saint-petersburg' },
  ];
  const local = filterBlogFeedByCity(posts, 'kaliningrad');
  assert.equal(local.length, 0);
});

test('filterBlogFeedByCity: NN aliases and Russian name resolve to article citySlug', () => {
  const posts = [
    { slug: 'a', citySlug: 'nizhny-novgorod' },
    { slug: 'b', citySlug: 'nizhny-novgorod' },
    { slug: 'c', citySlug: 'nizhny-novgorod' },
    { slug: 'd', citySlug: 'moscow' },
  ];
  assert.equal(filterBlogFeedByCity(posts, 'nizhny-novgorod').length, 3);
  assert.equal(filterBlogFeedByCity(posts, 'nizhniy-novgorod').length, 3);
  assert.equal(filterBlogFeedByCity(posts, 'Нижний Новгород').length, 3);
});

test('filterBlogFeedByCity: multi-city post matches tagged cities, not a fake multi slug', () => {
  const posts = [
    { slug: 'msk', citySlug: 'moscow', city: 'Москва' },
    {
      slug: 'myuzikly-teatr-novichok-msk-spb',
      citySlug: 'multi',
      city: 'Москва и Петербург',
    },
    { slug: 'spb', citySlug: 'saint-petersburg', city: 'Санкт-Петербург' },
  ];
  const moscow = filterBlogFeedByCity(posts, 'moscow').map((p) => p.slug);
  const spb = filterBlogFeedByCity(posts, 'saint-petersburg').map((p) => p.slug);
  const kazan = filterBlogFeedByCity(posts, 'kazan').map((p) => p.slug);
  assert.deepEqual(moscow, ['msk', 'myuzikly-teatr-novichok-msk-spb']);
  assert.deepEqual(spb, ['myuzikly-teatr-novichok-msk-spb', 'spb']);
  assert.deepEqual(kazan, []);
});

test('resolveBlogRankCitySlug: display name without destination → canonical NN slug', () => {
  assert.equal(resolveBlogRankCitySlug('Нижний Новгород', null, null, null), 'nizhny-novgorod');
  assert.equal(
    resolveBlogRankCitySlug('Нижний Новгород', 'nizhniy-novgorod', null, 'Нижний Новгород'),
    'nizhny-novgorod',
  );
});

test('rankBlogFeedByCity: city first then others (no drop)', () => {
  const ranked = rankBlogFeedByCity(
    [
      { slug: 'a', title: 'A', citySlug: 'moscow', publishedAt: '2026-01-01' },
      { slug: 'b', title: 'B', citySlug: 'kazan', publishedAt: '2026-06-01' },
      { slug: 'c', title: 'C', citySlug: 'multi', publishedAt: '2026-03-01' },
    ],
    'kazan',
  );
  assert.equal(ranked[0]?.slug, 'b');
  assert.equal(ranked[1]?.slug, 'c');
  assert.equal(ranked[2]?.slug, 'a');
  assert.equal(ranked.length, 3);
});

test('paginateBlogFeedByCursor: stable next page', () => {
  const posts = [
    { slug: 'one', publishedAt: '2026-06-03' },
    { slug: 'two', publishedAt: '2026-06-02' },
    { slug: 'three', publishedAt: '2026-06-01' },
  ];
  const first = paginateBlogFeedByCursor(posts, { limit: 2 });
  assert.deepEqual(
    first.items.map((p) => p.slug),
    ['one', 'two'],
  );
  assert.ok(first.nextCursor);
  const decoded = decodeBlogFeedCursor(first.nextCursor);
  assert.equal(decoded?.slug, 'two');
  const second = paginateBlogFeedByCursor(posts, { cursor: first.nextCursor, limit: 2 });
  assert.deepEqual(
    second.items.map((p) => p.slug),
    ['three'],
  );
  assert.equal(second.nextCursor, null);
  assert.ok(encodeBlogFeedCursor({ publishedAt: 'x', slug: 'y' }).length > 4);
});

test('groupPodborkiByCategory: sense blocks', () => {
  const sections = groupPodborkiByCategory([
    { slug: 'river-cruises', title: 'Речные', events: 10 },
    { slug: 'family-kids', title: 'Семьям', events: 5 },
    { slug: 'new-year', title: 'НГ', events: 2 },
  ]);
  assert.equal(sections.length, 3);
  assert.equal(sections[0]?.slug, 'by-type');
  assert.equal(sections[1]?.slug, 'for-whom');
  assert.equal(sections[2]?.slug, 'seasonal');
});

test('groupPodborkiByCategory: Moscow City Day lifts seasonal to front', () => {
  const sections = groupPodborkiByCategory([
    { slug: 'moscow-museums', title: 'Музеи и выставки в Москве', events: 40 },
    { slug: 'river-cruises', title: 'Речные', events: 20 },
    { slug: 'moscow-city-day', title: 'День города в Москве', events: 11 },
  ]);
  assert.equal(sections[0]?.slug, 'seasonal');
  assert.equal(sections[0]?.items[0]?.slug, 'moscow-city-day');
  assert.ok(sections.some((section) => section.slug === 'by-type'));
});

test('pickPodborkiFeatured prefers Moscow City Day over museums and river', () => {
  // Moscow City Day wins only while in season (August/September, Europe/Moscow). This
  // relied on the default `now = new Date()`, so it passed twice a year and failed the
  // rest - it broke on 2026-10-01. Pinning the date matches the off-season test below
  // and keeps the seasonal pin under test instead of the calendar.
  const inSeason = new Date('2026-09-14T12:00:00+03:00');
  const offSeason = new Date(
    '2026-10-14T12:00:00+03:00',
  );
  const featured = pickPodborkiFeatured([
    { slug: 'moscow-museums', title: 'Музеи', events: 61, layoutVariant: 'HERO_FEATURED' },
    { slug: 'river-cruises', title: 'Речные', events: 80 },
    { slug: 'moscow-city-day', title: 'День города в Москве', events: 11 },
  ], inSeason);
  assert.equal(featured?.slug, 'moscow-city-day');
  const trending = pickPodborkiTrending(
    [
      { slug: 'moscow-museums', title: 'Музеи', events: 61 },
      { slug: 'standup', title: 'Стендап', events: 40 },
      { slug: 'bus-tours', title: 'Автобус', events: 20 },
      { slug: 'family-kids', title: 'Семьям', events: 15 },
      { slug: 'moscow-dinner-boat', title: 'Ужин', events: 10 },
      { slug: 'new-year', title: 'НГ', events: 8 },
    ],
    'moscow-city-day',
    5,
  );
  assert.equal(trending.some((item) => item.slug === 'moscow-museums'), false);
  assert.equal(trending.some((item) => item.slug === 'moscow-museums'), false);
  assert.ok(trending.length >= 3 && trending.length <= 5);

  // Out of season the pin must not fire and the hero falls back to event count.
  const offSeasonItems = pickPodborkiFeatured(
    [
      { slug: 'moscow-museums', title: 'Музеи', events: 61 },
      { slug: 'river-cruises', title: 'Речные', events: 80 },
      { slug: 'moscow-city-day', title: 'День города в Москве', events: 11 },
    ],
    offSeason,
  );
  assert.equal(offSeasonItems?.slug, 'river-cruises');
});

test('seasonal-first category must not starve hero: full city pool still yields multi trend', () => {
  const cityItems = [
    { slug: 'moscow-city-day', title: 'День города', events: 13, categorySlug: 'seasonal' },
    { slug: 'new-year', title: 'Новый год', events: 5, categorySlug: 'seasonal' },
    { slug: 'river-cruises', title: 'Речные', events: 80, categorySlug: 'by-type' },
    { slug: 'standup', title: 'Стендап', events: 40, categorySlug: 'by-type' },
    { slug: 'bus-tours', title: 'Автобус', events: 20, categorySlug: 'by-type' },
    { slug: 'family-kids', title: 'Семьям', events: 15, categorySlug: 'for-whom' },
  ];
  const sections = groupPodborkiByCategory(cityItems);
  assert.equal(sections[0]?.slug, 'seasonal');
  // Bug repro: filtering hero to seasonal alone left 1 trend + empty grid.
  const seasonalOnly = cityItems.filter((item) => item.categorySlug === 'seasonal');
  assert.equal(pickPodborkiTrending(seasonalOnly, 'moscow-city-day', 5, new Date('2026-12-10T12:00:00+03:00')).length, 1);
  // Fix: hero from full city catalog.
  // Pinned in-season date: the seasonal pin only fires in August/September, so the
  // default `now` made this fail from 2026-10-01 onward.
  const featured = pickPodborkiFeatured(cityItems, new Date('2026-09-14T12:00:00+03:00'));
  const trending = pickPodborkiTrending(cityItems, featured?.slug, 5);
  assert.equal(featured?.slug, 'moscow-city-day');
  assert.ok(trending.length >= 3);
  const gridAll = cityItems.filter((item) => item.slug !== featured?.slug);
  assert.ok(gridAll.length >= 4);
});

test('podborkiBentoSpan: river/city-day wide, standup narrow', () => {
  assert.equal(podborkiBentoSpan({ slug: 'river-cruises', events: 10 }), 2);
  assert.equal(podborkiBentoSpan({ slug: 'moscow-city-day', events: 5 }), 2);
  assert.equal(podborkiBentoSpan({ slug: 'standup', events: 40 }), 1);
  assert.equal(podborkiBentoSpan({ slug: 'new-year', categorySlug: 'seasonal' }), 2);
});

test('pickPodborkiFeatured skips moscow-city-day off season', () => {
  const items = [
    { slug: 'moscow-museums', title: 'Музеи', events: 61, layoutVariant: 'HERO_FEATURED' },
    { slug: 'river-cruises', title: 'Речные', events: 80 },
    { slug: 'moscow-city-day', title: 'День города в Москве', events: 11 },
  ];
  const midWinter = new Date('2026-02-10T12:00:00+03:00');
  assert.equal(pickPodborkiFeatured(items, midWinter)?.slug, 'moscow-museums');
  const midAugust = new Date('2026-08-14T12:00:00+03:00');
  assert.equal(pickPodborkiFeatured(items, midAugust)?.slug, 'moscow-city-day');
});

test('landingMatchesMood: romantic / kids / budget heuristics', () => {
  assert.equal(landingMatchesMood({ slug: 'river-cruises', title: 'Речные' }, 'romantic'), true);
  assert.equal(landingMatchesMood({ slug: 'standup', title: 'Стендап' }, 'romantic'), false);
  assert.equal(landingMatchesMood({ slug: 'family-kids', title: 'С детьми' }, 'kids'), true);
  assert.equal(landingMatchesMood({ slug: 'walking-tours', title: 'Пешком', priceFrom: 0 }, 'budget'), true);
  assert.equal(landingMatchesMood({ slug: 'moscow-museums', title: 'Музеи' }, 'rain'), true);
});

test('filterPodborkiByMood: null mood returns all', () => {
  const items = [
    { slug: 'standup', title: 'Стендап', events: 3 },
    { slug: 'family-kids', title: 'Семья', events: 2 },
  ];
  assert.equal(filterPodborkiByMood(items, null).length, 2);
  assert.equal(filterPodborkiByMood(items, 'kids').map((i) => i.slug).join(','), 'family-kids');
  assert.equal(filterPodborkiByMood(items, 'friends').map((i) => i.slug).join(','), 'standup');
});

test('New Year leads national and city hero despite older featured roles', () => {
  const now = new Date('2026-12-07T09:00:00+03:00');
  for (const slug of ['bridges-night', 'concerts-genre', 'river-cruises']) {
    const previous = { slug, title: slug, events: 120, layoutVariant: 'HERO_FEATURED' };
    const holiday = { slug: 'new-year', title: 'New Year', events: 1 };
    assert.equal(pickPodborkiFeatured([previous, holiday], now)?.slug, 'new-year');
    assert.equal(pickPodborkiFeatured([previous, {...holiday, events: 0}], now)?.slug, slug === 'concerts-genre' ? slug : undefined);
    assert.equal(pickPodborkiFeatured([previous], now)?.slug, slug === 'concerts-genre' ? slug : undefined);
    assert.ok(!pickPodborkiTrending([previous, holiday], 'new-year', 5, now).some((x) => x.slug === 'new-year'));
  }
});

test('New Year hero respects Moscow calendar boundaries and rejects empty inventory', () => {
  const x = [{ slug:'new-year', title:'New Year', events:2, layoutVariant:'HERO_FEATURED' }];
  assert.equal(pickPodborkiFeatured(x, new Date('2026-11-14T20:59:59Z')), null);
  assert.equal(pickPodborkiFeatured(x, new Date('2026-11-14T21:00:00Z'))?.slug, 'new-year');
  assert.equal(pickPodborkiFeatured(x, new Date('2027-01-15T20:59:59Z'))?.slug, 'new-year');
  assert.equal(pickPodborkiFeatured(x, new Date('2027-01-15T21:00:00Z')), null);
  assert.equal(pickPodborkiFeatured([{...x[0], events:0}], new Date('2026-12-07T09:00:00+03:00')), null);
});

test('winter tops exclude both water landings including old DB pins and fallback', () => {
  const winter = new Date('2026-12-11T12:00:00+03:00');
  const summer = new Date('2026-07-11T12:00:00+03:00');
  const river = { slug: 'river-cruises', title: 'River', events: 50, layoutVariant: 'HERO_FEATURED' };
  const bridges = { slug: 'bridges-night', title: 'Bridges', events: 40, layoutVariant: 'HERO_TRENDING' };
  const fallback = { slug: 'family-kids', title: 'Family', events: 5 };
  const rows = [river, bridges, fallback];
  assert.equal(pickPodborkiFeatured(rows, winter)?.slug, 'family-kids');
  assert.deepEqual(pickPodborkiTrending(rows, null, 5, winter), [fallback]);
  assert.equal(pickPodborkiFeatured([river, bridges], winter), null);
  assert.equal(pickPodborkiFeatured(rows, summer)?.slug, 'river-cruises');
  assert.deepEqual(pickPodborkiTrending(rows, river.slug, 5, summer), [bridges]);
  assert.deepEqual(rows.map((r) => r.slug), ['river-cruises','bridges-night','family-kids']);
});

test('winter top orders New Year, concerts and family ahead of older flags', () => {
  const now = new Date('2026-12-11T12:00:00+03:00');
  const rows = [
    {slug:'standup', title:'Standup', events:200, layoutVariant:'HERO_TRENDING'},
    {slug:'family-kids', title:'Families', events:1},
    {slug:'concerts-genre', title:'Concerts', events:3},
    {slug:'new-year', title:'Holiday', events:2},
  ];
  assert.equal(pickPodborkiFeatured(rows, now)?.slug, 'new-year');
  assert.deepEqual(pickPodborkiTrending(rows, 'new-year', 3, now).map((item) => item.slug),
    ['concerts-genre', 'family-kids', 'standup']);
  assert.equal(pickPodborkiFeatured(rows.map((item) => item.slug === 'new-year' ? {...item,events:0} : item), now)?.slug, 'concerts-genre');
});

test('numbered collection ranking starts with the New Year hero, then concerts and families', () => {
  const now = new Date('2026-12-11T19:00:00Z');
  const rows = [
    {slug:'concerts-genre',title:'Concerts',events:200},
    {slug:'new-year',title:'New Year',events:41},
    {slug:'family-kids',title:'Family',events:40},
    {slug:'river-cruises',title:'Cruises',events:19},
  ];
  const ranking = (items: typeof rows, date: Date) => pickPodborkiRankedList(items, pickPodborkiFeatured(items, date), 3, date).map(x => x.slug);
  assert.deepEqual(ranking(rows, now), ['new-year', 'concerts-genre', 'family-kids']);
  assert(!ranking(rows.map(x => x.slug === 'new-year' ? {...x,events:0} : x), now).includes('new-year'));
  assert(!ranking(rows, new Date('2027-06-01T12:00:00Z')).includes('new-year'));
  assert.deepEqual(pickPodborkiRankedList(rows,pickPodborkiFeatured(rows, now),1,now).map(x=>x.slug),['new-year']);
});
