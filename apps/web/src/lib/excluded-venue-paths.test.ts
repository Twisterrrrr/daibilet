import assert from 'node:assert/strict';
import test from 'node:test';

import { isExcludedProviderVenuePath } from './excluded-venue-paths.ts';
import { VENUE_PAGE_CACHE_TAG, venuePageCacheTag } from '../server/cache-config.ts';

test('excluded provider venue paths match exact aliases only', () => {
  assert.equal(isExcludedProviderVenuePath('/venues/muzei-garri-pottera'), true);
  assert.equal(isExcludedProviderVenuePath('/venues/muzei-garri-pottera/'), true);
  assert.equal(isExcludedProviderVenuePath('/venues/MUZEI-GARRI-POTTERA'), true);
  assert.equal(
    isExcludedProviderVenuePath('/venues/muzei-garri-pottera-683e8e0935b8fc7a60f565d3'),
    true,
  );
  assert.equal(isExcludedProviderVenuePath('/venues/venue_683e8e0935b8fc7a60f565d3'), true);
  assert.equal(isExcludedProviderVenuePath('/locations/muzei-garri-pottera'), true);
  assert.equal(isExcludedProviderVenuePath('/locations/muzei-garri-pottera-683e8e0935b8fc7a60f565d3'), true);

  // Novosibirsk "Хогвартс Холл" shares only the title prefix and stays public.
  assert.equal(
    isExcludedProviderVenuePath('/venues/muzei-garri-pottera-hogvarts-holl-688e4e01a7c61ff02c5f6ca7'),
    false,
  );
  assert.equal(isExcludedProviderVenuePath('/venues/muzei-garri-pottera-ekaterinburg'), false);
  assert.equal(isExcludedProviderVenuePath('/venues/muzei-garri-pottera-2'), false);
  assert.equal(isExcludedProviderVenuePath('/venues/ermitazh'), false);
  assert.equal(isExcludedProviderVenuePath('/events/muzei-garri-pottera-683e8e0935b8fc7a60f565d3'), false);
  assert.equal(isExcludedProviderVenuePath('/places/muzei-garri-pottera'), false);
  assert.equal(isExcludedProviderVenuePath('/venues/muzei-garri-pottera/extra'), false);
  assert.equal(isExcludedProviderVenuePath(''), false);
});

test('venue revalidation tag is per-slug and not the shared venue-page tag', () => {
  assert.equal(venuePageCacheTag('muzei-garri-pottera'), 'venue-page:muzei-garri-pottera');
  assert.equal(venuePageCacheTag(' Muzei-Garri-Pottera '), 'venue-page:muzei-garri-pottera');
  assert.notEqual(venuePageCacheTag('muzei-garri-pottera'), VENUE_PAGE_CACHE_TAG);
});
