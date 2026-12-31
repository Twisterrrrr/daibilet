import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  dedupeCrossSourceCatalogSessions,
  regroupMappedPublicCatalogSessions,
  sessionHasCoverImage,
} from './public-catalog-grouping.js';
import { isPublicCatalogExcludedMuseumAdmission } from './public-catalog-exclusions.js';
import type { PublicSessionDto } from './types/public.js';

function session(overrides: Partial<PublicSessionDto>): PublicSessionDto {
  return {
    id: 'event-1',
    slug: 'test',
    sourceSlug: 'test',
    title: 'Тест',
    city: 'Санкт-Петербург',
    destination: 'Санкт-Петербург',
    destinationType: 'city',
    venue: 'Причал 1',
    category: 'Экскурсии',
    tags: [],
    startsAt: '2026-08-01T12:00:00.000Z',
    dateLabel: '1 авг.',
    timeLabel: '15:00',
    timeBucket: 'day',
    priceFrom: 1000,
    imageUrl: 'https://cdn.example/event.jpg',
    ...overrides,
  } as PublicSessionDto;
}

test('sessionHasCoverImage rejects city placeholders', () => {
  assert.equal(sessionHasCoverImage({ imageUrl: '/images/cities/moscow.png' }), false);
  assert.equal(sessionHasCoverImage({ imageUrl: 'https://cdn.example/cover.jpg' }), true);
});

test('sessionHasCoverImage rejects sharp evt-auto category gradients', () => {
  assert.equal(
    sessionHasCoverImage({ imageUrl: '/images/events/generated/evt-auto-34e6ebcbf9bd.jpg' }),
    false,
  );
  assert.equal(
    sessionHasCoverImage({ imageUrl: '/images/venues/generated/venue-auto-abc123.jpg' }),
    false,
  );
});

test('regroupMappedPublicCatalogSessions merges slots by groupKey', () => {
  const grouped = regroupMappedPublicCatalogSessions([
    session({
      id: 'a',
      groupKey: 'g1',
      groupEventIds: ['a'],
      startsAt: '2026-08-02T12:00:00.000Z',
    }),
    session({
      id: 'b',
      groupKey: 'g1',
      groupEventIds: ['b'],
      startsAt: '2026-08-01T12:00:00.000Z',
    }),
  ]);
  assert.equal(grouped.length, 1);
  const merged = grouped[0];
  assert.ok(merged);
  assert.deepEqual(merged.groupEventIds, ['a', 'b']);
});


test('regroup preserves actual physical sessions and never invents representative purchases', () => {
  const startsAt = '2026-08-01T12:00:00.000Z';
  const purchaseUrl = 'https://ticketscloud.com/v1/widgets/common?event=physical-b';
  const physical = { id: 'physical-b', eventId: 'b', startsAt, purchaseUrl, dateLabel: '1 Aug', timeLabel: '15:00' };
  const next = { ...physical, id: 'physical-c', eventId: 'c', startsAt: '2026-08-01T13:00:00.000Z' };
  const result = regroupMappedPublicCatalogSessions([
    session({ id: 'a', groupKey: 'real', startsAt, purchaseUrl, purchaseReady: true, groupEventIds: ['a','b'], upcomingSlots: [physical] }),
    session({ id: 'd', groupKey: 'real', startsAt, purchaseUrl, purchaseReady: true, groupEventIds: ['d'] }),
    session({ id: 'c', groupKey: 'real', startsAt: next.startsAt, purchaseUrl, purchaseReady: true, groupEventIds: ['c'], upcomingSlots: [next] }),
  ]);
  assert.deepEqual(result[0]?.upcomingSlots, [physical, next]);
  assert.deepEqual(new Set(result[0]?.groupEventIds), new Set(['a','b','c','d']));
});

test('physical slot wins when an earlier display fallback has the same event and time', () => {
  const startsAt = '2026-08-01T12:00:00.000Z';
  const physical = {id:'session-a', eventId:'a', startsAt, dateLabel:'1 Aug', timeLabel:'15:00', purchaseUrl:'https://ticketscloud.com/v1/widgets/common?event=physical-a'};
  const result = regroupMappedPublicCatalogSessions([
    session({id:'a',groupKey:'same',startsAt,purchaseUrl:'https://ticketscloud.com/v1/widgets/common?event=a'}),
    session({id:'b',groupKey:'same',startsAt,groupEventIds:['a','b'],upcomingSlots:[physical]}),
  ]);
  assert.deepEqual(result[0]?.upcomingSlots,[physical]);
});

test('regroup display-only fallback cannot expose a purchase action without a physical ID', () => {
  const result = regroupMappedPublicCatalogSessions([
    session({ id: 'a', groupKey: 'display', purchaseUrl: 'https://ticketscloud.com/v1/widgets/common?event=a', purchaseReady: true }),
  ]);
  assert.equal(result[0]?.upcomingSlots?.length, 1);
  assert.equal(result[0]?.upcomingSlots?.[0]?.id, undefined);
  assert.equal(result[0]?.upcomingSlots?.[0]?.purchaseUrl, null);
  assert.equal(result[0]?.purchaseReady, true);
});

test('catalog SQL groups ambiguous TC meta records by provider, title and venue context', () => {
  const catalogSql = readFileSync(new URL('./public-catalog.dto.ts', import.meta.url), 'utf8');
  const resolvedMetaBranch = catalogSql.indexOf(
    'when nullif(trim("tcMetaExternalId"), \'\') is not null and "tcMetaCount" = 1 then',
  );
  const fallbackBranch = catalogSql.indexOf('end as "groupKey"', resolvedMetaBranch);

  assert.notEqual(resolvedMetaBranch, -1);
  assert.ok(fallbackBranch > resolvedMetaBranch);
  assert.doesNotMatch(catalogSql, /when "tcMetaCount" > 1 then concat_ws\('\|', 'tc-unresolved', id\)/);
  assert.match(catalogSql, /'provider-title-location'/);
  assert.match(catalogSql, /lower\(regexp_replace\(trim\(coalesce\("venueAddress", ''\)\)/);
});

test('dedupeCrossSourceCatalogSessions leaves non-widget sessions untouched', () => {
  const input = [session({ id: 'only' })];
  assert.deepEqual(dedupeCrossSourceCatalogSessions(input), input);
});

test('catalog excludes Harry Potter museum admissions without hiding themed shows', () => {
  assert.equal(
    isPublicCatalogExcludedMuseumAdmission(
      session({ title: 'Взрослый билет', venue: 'Музей Гарри Поттера' }),
    ),
    true,
  );
  assert.equal(
    isPublicCatalogExcludedMuseumAdmission(
      session({
        title: 'Комбо-квест',
        venue: 'Перинные ряды',
        venueSlug: 'muzei-garri-pottera-683e8e0935b8fc7a60f565d3',
      }),
    ),
    true,
  );
  assert.equal(
    isPublicCatalogExcludedMuseumAdmission(
      session({
        title: 'Музей Гарри Поттера',
        venue: 'Музей Гарри Поттера',
        groupKey: 'merge|harry-potter-spb|санкт-петербург|музей гарри поттера',
      }),
    ),
    false,
  );
  assert.equal(
    isPublicCatalogExcludedMuseumAdmission(
      session({
        title: 'Гарри Поттер: музыкальное шоу в планетарии',
        venue: 'Планетарий 1',
        slug: 'garri-potter-muzykalnoe-shou',
      }),
    ),
    false,
  );
});
