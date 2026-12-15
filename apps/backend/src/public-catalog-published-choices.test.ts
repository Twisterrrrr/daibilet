import assert from 'node:assert/strict';
import test from 'node:test';

import { projectPublishedCatalogChoices } from './public-catalog-published-choices.ts';

test('only published IDs and offer selectors enter the query parameters', () => {
  const rows = [
    { id: 'event-1', offerTitle: 'Standard', offerSourceCode: 'TICKETSCLOUD', widgetUrl: 'example', priceFrom: 1200 },
    { id: 'event-2' },
  ];
  const result = projectPublishedCatalogChoices(rows);
  assert.deepEqual(JSON.parse(result.previousIds), ['event-1', 'event-2']);
  assert.deepEqual(JSON.parse(result.previousOffers), [
    { id: 'event-1', offerTitle: 'Standard', offerSourceCode: 'TICKETSCLOUD', widgetUrl: 'example', deeplinkUrl: null },
    { id: 'event-2', offerTitle: null, offerSourceCode: null, widgetUrl: null, deeplinkUrl: null },
  ]);
});

test('invalid reference data is rejected rather than selecting different public cards', () => {
  for (const rows of [[], [null], [{ id: '' }], [{ id: 'a' }, { id: 'a' }], [{ id: 'a', offerTitle: 4 }]]) {
    assert.throws(() => projectPublishedCatalogChoices(rows));
  }
});
