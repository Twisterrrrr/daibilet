import assert from 'node:assert/strict';
import test from 'node:test';
import { mapGroupedPublicSession, type PublicCatalogMappingRow } from './public-catalog.mapper.js';

test('catalog mapper keeps the UTC instant and produces stable city-local labels', () => {
  const row = {
    id: 'event-local-1', slug: 'test-event', externalId: 'tc-event-parent',
    sourceCode: 'TICKETSCLOUD', sourceName: 'Ticketscloud', sourceLabel: 'Ticketscloud',
    title: 'Тестовая прогулка', description: null, kind: 'RECURRING', sourceStatus: null,
    imageUrl: null, category: 'Экскурсии', cityId: 'city-vvo', city: 'Владивосток',
    citySlug: 'vladivostok', cityHeroImageUrl: null, cityIsDestination: true,
    regionId: null, regionSlug: null, regionTitle: null, venueId: 'venue-1', venueSlug: 'pier',
    venue: 'Причал', venueAddress: null, venueHeroImageUrl: null, venueKind: 'PIER',
    overrideTitle: null, overrideMergeGroupKey: null, overrideDescription: null,
    overrideShortDescription: null, overrideImageUrl: null, offerSourceCode: 'TICKETSCLOUD',
    offerTitle: null, offerPriceRub: 1000, offerWidgetUrl: null, offerDeeplinkUrl: null,
    startsAt: '2026-12-10T12:00:00.000Z', tags: [], subcategories: [], groupKey: 'tc|test',
    groupEventIds: ['event-local-1'], groupedEventsCount: 1, sessionCount: 1, priceFrom: 1000,
    vacant: 10, upcomingSlots: [{ eventId: 'event-local-1', startsAt: '2026-12-10T12:00:00.000Z' }],
  } as PublicCatalogMappingRow;
  const first = mapGroupedPublicSession(row);
  const second = mapGroupedPublicSession(row);
  assert.ok(first);
  assert.equal(first.startsAt, '2026-12-10T12:00:00.000Z');
  assert.equal(first.timeLabel, '22:00');
  assert.equal(second?.timeLabel, first.timeLabel);
});
