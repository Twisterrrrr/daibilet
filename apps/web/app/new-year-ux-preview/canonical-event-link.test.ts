import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalLandingEventHref, isNewYearLandingLinkPilot } from './canonical-event-link';

test('uses the exact matching, explicitly indexable EventPage slug', () => {
  assert.equal(canonicalLandingEventHref({
    eventPageSlug: 'zimnyaya-skazka-kaliningrad',
    eventPageIndexableSlug: 'zimnyaya-skazka-kaliningrad',
  }), '/events/zimnyaya-skazka-kaliningrad');
});

test('never substitutes physical, published-only, absent or conflicting slugs', () => {
  for (const event of [
    {},
    { eventPageSlug: 'public-without-index', eventPageIndexableSlug: null },
    { eventPageSlug: null, eventPageIndexableSlug: 'index-without-eventpage' },
    { eventPageSlug: 'older-slot', eventPageIndexableSlug: 'different-eventpage' },
  ]) {
    assert.equal(canonicalLandingEventHref(event), null);
  }
});

test('does not generate open redirects, parameters, wildcards or malformed URLs', () => {
  for (const slug of ['//host', '../legacy', 'a/b', 'a?buy=1', 'a#slot', 'a%2Fb', ' a ', '-a', 'a--b', 'javascript:alert(1)']) {
    assert.equal(canonicalLandingEventHref({ eventPageSlug: slug, eventPageIndexableSlug: slug }), null, slug);
  }
});

test('the rollout gate permits only the two exact city landing paths', () => {
  for (const path of ['/novyj-god/saint-petersburg', '/novyj-god/kaliningrad']) {
    assert.equal(isNewYearLandingLinkPilot(path), true, path);
  }
  for (const path of ['/novyj-god', '/novyj-god/moscow', '/novyj-god/kaliningrad-oblast', '/novyj-god/saint-petersburg/extra', '/new-year-ux-preview', '/kontserty/kaliningrad', '/novyj-god/kaliningrad?foo=1']) {
    assert.equal(isNewYearLandingLinkPilot(path), false, path);
  }
});
