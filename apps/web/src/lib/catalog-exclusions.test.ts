import assert from 'node:assert/strict';
import test from 'node:test';

import { isCatalogExcludedHpProviderSession, isCatalogExcludedMuseumAdmission } from './catalog-exclusions';

test('excludes Harry Potter museum admissions from stale web payloads', () => {
  assert.equal(isCatalogExcludedMuseumAdmission({ title: 'Музей Гарри Поттера' }), true);
  assert.equal(
    isCatalogExcludedMuseumAdmission({
      title: 'Взрослый билет',
      venueSlug: 'muzei-garri-pottera-683e8e0935b8fc7a60f565d3',
    }),
    true,
  );
});

test('keeps themed events outside the museum', () => {
  assert.equal(
    isCatalogExcludedMuseumAdmission({
      title: 'Гарри Поттер: музыкальное шоу в планетарии',
      slug: 'garri-potter-muzykalnoe-shou',
      venue: 'Планетарий 1',
    }),
    false,
  );
});

test('excludes the terminated supplier group and venue, keeps other provider sessions', () => {
  assert.equal(
    isCatalogExcludedHpProviderSession({
      groupKey: 'merge|harry-potter-spb|санкт-петербург|музей гарри поттера',
      venueId: 'venue_683e8e0935b8fc7a60f565d3',
      cityId: 'city_498817',
      purchaseProvider: 'TICKETSCLOUD',
    }),
    true,
  );
  assert.equal(
    isCatalogExcludedHpProviderSession({
      groupKey: 'teplohod|экскурсия',
      venueId: 'venue_683e8e0935b8fc7a60f565d3',
      cityId: 'city_498817',
      purchaseProvider: 'TEPLOHOD',
    }),
    false,
  );
  assert.equal(
    isCatalogExcludedHpProviderSession({
      groupKey: 'merge|harry-potter-spb-novosibirsk|новосибирск|хогвартс холл',
      venueId: 'venue_other',
      cityId: 'city_1496747',
      purchaseProvider: 'TICKETSCLOUD',
    }),
    false,
  );
});
