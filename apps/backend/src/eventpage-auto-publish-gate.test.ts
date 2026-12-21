import assert from 'node:assert/strict';
import test from 'node:test';

import {
  evaluateEventPageAutoPublishGate,
  EVENTPAGE_MIN_DESCRIPTION_LENGTH,
  isSellBlockedSessionStatus,
  plainReadinessTextLength,
  resolveEventPageRewriteMode,
} from './eventpage-auto-publish-gate.js';

function healthy(overrides: Record<string, unknown> = {}) {
  return {
    candidate: { id: 'page-1', slug: 'show-moskva', status: 'DRAFT', publishedAt: null, isIndexable: false },
    linkedEvents: 1,
    groupCities: 1,
    groupVenues: 1,
    event: {
      id: 'evt-1',
      status: 'READY',
      kind: 'SINGLE',
      title: 'Новогоднее шоу',
      hasCategory: true,
      hasSubcategory: true,
      hasImage: true,
      city: 'Москва',
      venue: 'Дом культуры',
      descriptionLength: 400,
    },
    sessionsFutureSellable: 3,
    sessionsFuture: 3,
    activeOffers: 1,
    duplicate: { groupPages: 1, groupHasIndexablePage: false },
    ...overrides,
  } as Parameters<typeof evaluateEventPageAutoPublishGate>[0];
}

test('gate: healthy confirmed candidate passes and is publishable as is', () => {
  const result = evaluateEventPageAutoPublishGate(healthy());
  assert.equal(result.decision, 'PASS');
  assert.equal(result.publishableAsIs, true);
  assert.equal(result.reasons.length, 0);
  assert.equal(result.rewrite.mode, 'publish_as_is');
  assert.equal(result.rewrite.required, false);
  assert.deepEqual(result.seo, { indexable: true, canonical: 'self' });
});

test('gate: absence of rewrite never blocks a PASS page (voluntary modes stay optional)', () => {
  const pass = evaluateEventPageAutoPublishGate(healthy());
  assert.equal(resolveEventPageRewriteMode(pass, 'publish_as_is').allowed, true);
  assert.equal(resolveEventPageRewriteMode(pass, 'rewrite_before_publish').allowed, true);
  assert.equal(resolveEventPageRewriteMode(pass, 'publish_then_rewrite').required, false);
});

test('gate: weak description holds the candidate and suggests rewrite_before_publish', () => {
  const result = evaluateEventPageAutoPublishGate(
    healthy({ event: { ...healthy().event, descriptionLength: EVENTPAGE_MIN_DESCRIPTION_LENGTH - 1 } }),
  );
  assert.equal(result.decision, 'HOLD');
  assert.ok(result.reasons.some((r) => r.code === 'WEAK_DESCRIPTION'));
  assert.equal(result.rewrite.mode, 'rewrite_before_publish');
  assert.equal(result.rewrite.required, true);
  assert.deepEqual(result.seo, { indexable: false, canonical: 'inherit' });
});

test('gate: description at the threshold is enough', () => {
  const result = evaluateEventPageAutoPublishGate(
    healthy({ event: { ...healthy().event, descriptionLength: EVENTPAGE_MIN_DESCRIPTION_LENGTH } }),
  );
  assert.equal(result.decision, 'PASS');
});

test('gate: REVIEW event is not confirmed and stays HOLD', () => {
  const result = evaluateEventPageAutoPublishGate(healthy({ event: { ...healthy().event, status: 'REVIEW' } }));
  assert.equal(result.decision, 'HOLD');
  assert.ok(result.reasons.some((r) => r.code === 'EVENT_NOT_CONFIRMED'));
});

test('gate: hidden event is EXCLUDE', () => {
  const result = evaluateEventPageAutoPublishGate(healthy({ event: { ...healthy().event, status: 'HIDDEN' } }));
  assert.equal(result.decision, 'EXCLUDE');
  assert.ok(result.reasons.some((r) => r.code === 'EVENT_HIDDEN'));
});

test('gate: no future sessions is EXCLUDE, not sellable only is EXCLUDE with distinct reason', () => {
  const none = evaluateEventPageAutoPublishGate(healthy({ sessionsFutureSellable: 0, sessionsFuture: 0 }));
  assert.equal(none.decision, 'EXCLUDE');
  assert.ok(none.reasons.some((r) => r.code === 'NO_FUTURE_SESSIONS'));
  const blocked = evaluateEventPageAutoPublishGate(healthy({ sessionsFutureSellable: 0, sessionsFuture: 2 }));
  assert.equal(blocked.decision, 'EXCLUDE');
  assert.ok(blocked.reasons.some((r) => r.code === 'NO_SELLABLE_FUTURE_SESSIONS'));
});

test('gate: OPEN_DATE with active offer needs no dated session', () => {
  const result = evaluateEventPageAutoPublishGate(
    healthy({ event: { ...healthy().event, kind: 'OPEN_DATE' }, sessionsFutureSellable: 0, sessionsFuture: 0, activeOffers: 2 }),
  );
  assert.equal(result.decision, 'PASS');
});

test('gate: missing city/venue/category and missing purchase entry stay HOLD', () => {
  const noVenue = evaluateEventPageAutoPublishGate(healthy({ event: { ...healthy().event, venue: '' } }));
  assert.equal(noVenue.decision, 'HOLD');
  assert.ok(noVenue.reasons.some((r) => r.code === 'MISSING_VENUE'));
  const noCategory = evaluateEventPageAutoPublishGate(healthy({ event: { ...healthy().event, hasCategory: false } }));
  assert.equal(noCategory.decision, 'HOLD');
  assert.ok(noCategory.reasons.some((r) => r.code === 'MISSING_CATEGORY'));
  const noOffer = evaluateEventPageAutoPublishGate(healthy({ activeOffers: 0 }));
  assert.equal(noOffer.decision, 'HOLD');
  assert.ok(noOffer.reasons.some((r) => r.code === 'MISSING_PURCHASE_ENTRY'));
});

test('gate: duplicate of an indexable page is EXCLUDE, identity collision without indexable is HOLD', () => {
  const dupLive = evaluateEventPageAutoPublishGate(
    healthy({ duplicate: { groupPages: 2, groupHasIndexablePage: true } }),
  );
  assert.equal(dupLive.decision, 'EXCLUDE');
  assert.ok(dupLive.reasons.some((r) => r.code === 'DUPLICATE_OF_INDEXABLE_PAGE'));

  const dupDraft = evaluateEventPageAutoPublishGate(
    healthy({ duplicate: { groupPages: 3, groupHasIndexablePage: false } }),
  );
  assert.equal(dupDraft.decision, 'HOLD');
  assert.ok(dupDraft.reasons.some((r) => r.code === 'DUPLICATE_SOURCE_IDENTITY'));
});

test('gate: multi-event grouping is fine inside one city+venue, HOLD when it spans several', () => {
  const same = evaluateEventPageAutoPublishGate(healthy({ linkedEvents: 3, groupCities: 1, groupVenues: 1 }));
  assert.equal(same.decision, 'PASS');
  const mixed = evaluateEventPageAutoPublishGate(healthy({ linkedEvents: 3, groupCities: 1, groupVenues: 2 }));
  assert.equal(mixed.decision, 'HOLD');
  assert.ok(mixed.reasons.some((r) => r.code === 'MULTI_EVENT_GROUPING_REVIEW'));
});

test('gate: medium readiness warnings do not block publication', () => {
  const result = evaluateEventPageAutoPublishGate(
    healthy({ event: { ...healthy().event, hasSubcategory: false, hasImage: false } }),
  );
  assert.equal(result.decision, 'PASS');
  assert.deepEqual(result.warnings.map((w) => w.code).sort(), ['MISSING_IMAGE', 'MISSING_SUBCATEGORY']);
});

test('gate helpers: plain text length strips markup and sale-blocked statuses are recognised', () => {
  assert.equal(plainReadinessTextLength('<p>Привет <b>мир</b></p>'), 'Привет мир'.length);
  assert.equal(isSellBlockedSessionStatus('WIDGET_BLOCKED'), true);
  assert.equal(isSellBlockedSessionStatus('active'), false);
});

