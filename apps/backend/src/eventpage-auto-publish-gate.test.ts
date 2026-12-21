import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clipSourceSummary,
  evaluateEventPageAutoPublishGate,
  evaluateEventPageSeoIndexation,
  EVENTPAGE_MIN_DESCRIPTION_LENGTH,
  isSellBlockedSessionStatus,
  plainReadinessTextLength,
  resolveEventPageRewriteMode,
} from './eventpage-auto-publish-gate.js';

const LONG_TEXT = 'Большое описание события с фактами о программе, площадке и времени начала. '.repeat(8);

function evt(overrides: Record<string, unknown> = {}) {
  return {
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
    sourceDescription: LONG_TEXT,
    ...overrides,
  };
}

function healthy(overrides: Record<string, unknown> = {}) {
  return {
    candidate: { id: 'page-1', slug: 'show-moskva', status: 'DRAFT', publishedAt: null, isIndexable: false },
    page: { summary: '', contentText: '', origin: 'NONE' },
    linkedEvents: [evt()],
    sessionsFutureSellable: 3,
    sessionsFuture: 3,
    activeOffers: 1,
    duplicate: { groupPages: 1, groupHasIndexablePage: false },
    ...overrides,
  } as Parameters<typeof evaluateEventPageAutoPublishGate>[0];
}

test('gate: healthy confirmed candidate passes and is publish-eligible (not yet indexable)', () => {
  const result = evaluateEventPageAutoPublishGate(healthy());
  assert.equal(result.decision, 'PASS');
  assert.equal(result.publishableAsIs, true);
  assert.equal(result.publishEligible, true);
  assert.equal(result.exclusion, null);
  assert.equal(result.reasons.length, 0);
  assert.equal(result.rewrite.mode, 'publish_as_is');
  assert.equal(result.rewrite.required, false);
  assert.equal('seo' in result, false);
});

test('remark 1: empty page gets a safe fill plan from the verified source description', () => {
  const result = evaluateEventPageAutoPublishGate(healthy());
  assert.equal(result.text.pageTextLength, 0);
  assert.ok(result.text.sourceTextLength >= EVENTPAGE_MIN_DESCRIPTION_LENGTH);
  assert.equal(result.text.textOk, true);
  assert.equal(result.text.fill.action, 'fill_from_source');
  assert.equal(result.text.fill.preservesEditorialContent, true);
  assert.equal(result.text.fill.provenance?.kind, 'SOURCE_DESCRIPTION');
  assert.equal(result.text.fill.provenance?.eventId, 'evt-1');
  assert.ok((result.text.fill.summary || '').length > 0);
  assert.ok((result.text.fill.summary || '').length <= 600);
});

test('remark 1: gate checks actual page text, not only Event.descriptionLength', () => {
  const shortPage = evaluateEventPageAutoPublishGate(
    healthy({ page: { summary: 'Коротко', contentText: '', origin: 'SOURCE' } }),
  );
  assert.equal(shortPage.decision, 'HOLD');
  assert.ok(shortPage.reasons.some((r) => r.code === 'WEAK_DESCRIPTION'));
  assert.equal(shortPage.text.pageTextLength, plainReadinessTextLength('Коротко'));
  assert.equal(shortPage.text.fill.action, 'no_change_existing');

  const richPage = evaluateEventPageAutoPublishGate(
    healthy({ page: { summary: LONG_TEXT, contentText: '', origin: 'SOURCE' } }),
  );
  assert.equal(richPage.decision, 'PASS');
  assert.equal(richPage.text.fill.action, 'no_change_existing');
});

test('remark 1: EDITORIAL content is never overwritten by the fill plan', () => {
  const result = evaluateEventPageAutoPublishGate(
    healthy({ page: { summary: LONG_TEXT, contentText: LONG_TEXT, origin: 'EDITORIAL' } }),
  );
  assert.equal(result.decision, 'PASS');
  assert.equal(result.text.fill.action, 'no_change_editorial');
  assert.equal(result.text.fill.preservesEditorialContent, true);
  assert.equal(result.text.fill.summary, undefined);
});

test('remark 1: weak source without any text holds the candidate', () => {
  const result = evaluateEventPageAutoPublishGate(
    healthy({ linkedEvents: [evt({ descriptionLength: 40, sourceDescription: 'Мало текста' })] }),
  );
  assert.equal(result.decision, 'HOLD');
  assert.ok(result.reasons.some((r) => r.code === 'WEAK_DESCRIPTION'));
  assert.equal(result.text.fill.action, 'hold_weak_source');
});

test('remark 2: EXCLUDE from missing sessions is recomputable, not terminal', () => {
  const noSessions = evaluateEventPageAutoPublishGate(healthy({ sessionsFutureSellable: 0, sessionsFuture: 0 }));
  assert.equal(noSessions.decision, 'EXCLUDE');
  assert.equal(noSessions.exclusion, 'recomputable');
  const reason = noSessions.reasons.find((r) => r.code === 'NO_FUTURE_SESSIONS');
  assert.equal(reason?.recomputable, true);

  const notSellable = evaluateEventPageAutoPublishGate(healthy({ sessionsFutureSellable: 0, sessionsFuture: 2 }));
  assert.equal(notSellable.decision, 'EXCLUDE');
  assert.equal(notSellable.exclusion, 'recomputable');

  const nextPass = evaluateEventPageAutoPublishGate(healthy({ sessionsFutureSellable: 1, sessionsFuture: 1 }));
  assert.equal(nextPass.decision, 'PASS');
});

test('remark 2: hidden events and live duplicates stay terminal EXCLUDE', () => {
  const hidden = evaluateEventPageAutoPublishGate(healthy({ linkedEvents: [evt({ status: 'HIDDEN' })] }));
  assert.equal(hidden.decision, 'EXCLUDE');
  assert.equal(hidden.exclusion, 'terminal');

  const dup = evaluateEventPageAutoPublishGate(healthy({ duplicate: { groupPages: 2, groupHasIndexablePage: true } }));
  assert.equal(dup.decision, 'EXCLUDE');
  assert.equal(dup.exclusion, 'terminal');
});

test('remark 3: grouped EventPage validates every linked Event, not only the primary', () => {
  const withReview = evaluateEventPageAutoPublishGate(
    healthy({ linkedEvents: [evt(), evt({ id: 'evt-2', status: 'REVIEW' })] }),
  );
  assert.equal(withReview.decision, 'HOLD');
  assert.deepEqual(withReview.reasons.find((r) => r.code === 'EVENT_NOT_CONFIRMED')?.eventIds, ['evt-2']);

  const memberHidden = evaluateEventPageAutoPublishGate(
    healthy({ linkedEvents: [evt(), evt({ id: 'evt-3', status: 'HIDDEN' })] }),
  );
  assert.equal(memberHidden.decision, 'PASS');
  assert.deepEqual(memberHidden.warnings.find((r) => r.code === 'GROUP_MEMBER_HIDDEN')?.eventIds, ['evt-3']);

  const memberNoCategory = evaluateEventPageAutoPublishGate(
    healthy({ linkedEvents: [evt(), evt({ id: 'evt-4', hasCategory: false })] }),
  );
  assert.equal(memberNoCategory.decision, 'HOLD');
  assert.deepEqual(memberNoCategory.reasons.find((r) => r.code === 'MISSING_CATEGORY')?.eventIds, ['evt-4']);

  const memberNoVenue = evaluateEventPageAutoPublishGate(
    healthy({ linkedEvents: [evt(), evt({ id: 'evt-5', venue: '' })] }),
  );
  assert.equal(memberNoVenue.decision, 'HOLD');
  assert.deepEqual(memberNoVenue.reasons.find((r) => r.code === 'MISSING_VENUE')?.eventIds, ['evt-5']);
});

test('remark 3: grouping stays valid only inside one city and one venue', () => {
  const same = evaluateEventPageAutoPublishGate(healthy({ linkedEvents: [evt(), evt({ id: 'evt-2' })] }));
  assert.equal(same.decision, 'PASS');
  const otherVenue = evaluateEventPageAutoPublishGate(
    healthy({ linkedEvents: [evt(), evt({ id: 'evt-2', venue: 'Другой зал' })] }),
  );
  assert.equal(otherVenue.decision, 'HOLD');
  assert.ok(otherVenue.reasons.some((r) => r.code === 'MULTI_EVENT_GROUPING_REVIEW'));
  const otherCity = evaluateEventPageAutoPublishGate(
    healthy({ linkedEvents: [evt(), evt({ id: 'evt-2', city: 'Казань' })] }),
  );
  assert.equal(otherCity.decision, 'HOLD');
});

test('remark 4: Gate PASS is not SEO indexation; indexation requires READY + published + checks', () => {
  const gate = evaluateEventPageAutoPublishGate(healthy());
  assert.equal(gate.decision, 'PASS');
  const draftSeo = evaluateEventPageSeoIndexation({
    page: { status: 'DRAFT', publishedAt: null, isIndexable: false, slug: 'show-moskva' },
    robotsNoindex: true,
    sitemapIncludesPage: false,
  });
  assert.equal(draftSeo.ready, false);
  assert.equal(draftSeo.indexable, false);
  assert.equal(draftSeo.sitemap, 'exclude');

  const okSeo = evaluateEventPageSeoIndexation({
    page: { status: 'READY', publishedAt: '2026-12-22T00:00:00.000Z', isIndexable: true, slug: 'show-moskva', canonicalPath: null },
    robotsNoindex: false,
    sitemapIncludesPage: true,
    hasPublishedEvents: true,
  });
  assert.equal(okSeo.ready, true);
  assert.equal(okSeo.indexable, true);
  assert.equal(okSeo.canonicalPath, '/events/show-moskva');
  assert.equal(okSeo.sitemap, 'include');
  assert.deepEqual(okSeo.reasons, []);
});

test('remark 4: robots noindex, canonical mismatch, missing sitemap confirmation block indexation', () => {
  const page = { status: 'READY', publishedAt: '2026-12-22T00:00:00.000Z', isIndexable: true, slug: 'show-moskva' };
  const robots = evaluateEventPageSeoIndexation({ page, robotsNoindex: true, sitemapIncludesPage: true });
  assert.equal(robots.indexable, false);
  assert.ok(robots.reasons.includes('ROBOTS_NOINDEX'));

  const canonical = evaluateEventPageSeoIndexation({
    page: { ...page, canonicalPath: '/events/other-slug' },
    robotsNoindex: false,
    sitemapIncludesPage: true,
  });
  assert.equal(canonical.indexable, false);
  assert.ok(canonical.reasons.includes('CANONICAL_MISMATCH'));

  const noSitemap = evaluateEventPageSeoIndexation({ page, robotsNoindex: false, sitemapIncludesPage: false });
  assert.equal(noSitemap.indexable, true);
  assert.equal(noSitemap.sitemap, 'exclude');
  assert.ok(noSitemap.reasons.includes('SITEMAP_NOT_CONFIRMED'));

  const unpublished = evaluateEventPageSeoIndexation({ page: { ...page, publishedAt: null }, robotsNoindex: false, sitemapIncludesPage: true });
  assert.equal(unpublished.ready, false);
  assert.equal(unpublished.indexable, false);
});


test('gate: REVIEW primary, missing fields and missing offer stay HOLD', () => {
  const review = evaluateEventPageAutoPublishGate(healthy({ linkedEvents: [evt({ status: 'REVIEW' })] }));
  assert.equal(review.decision, 'HOLD');
  assert.ok(review.reasons.some((r) => r.code === 'EVENT_NOT_CONFIRMED'));

  const noCategory = evaluateEventPageAutoPublishGate(healthy({ linkedEvents: [evt({ hasCategory: false })] }));
  assert.equal(noCategory.decision, 'HOLD');

  const noOffer = evaluateEventPageAutoPublishGate(healthy({ activeOffers: 0 }));
  assert.equal(noOffer.decision, 'HOLD');
  assert.ok(noOffer.reasons.some((r) => r.code === 'MISSING_PURCHASE_ENTRY'));

  const dupDraft = evaluateEventPageAutoPublishGate(healthy({ duplicate: { groupPages: 3, groupHasIndexablePage: false } }));
  assert.equal(dupDraft.decision, 'HOLD');
  assert.ok(dupDraft.reasons.some((r) => r.code === 'DUPLICATE_SOURCE_IDENTITY'));
});

test('gate: OPEN_DATE with active offer does not need a dated session', () => {
  const result = evaluateEventPageAutoPublishGate(
    healthy({ linkedEvents: [evt({ kind: 'OPEN_DATE' })], sessionsFutureSellable: 0, sessionsFuture: 0, activeOffers: 2 }),
  );
  assert.equal(result.decision, 'PASS');
});

test('gate: medium readiness warnings do not block publication', () => {
  const result = evaluateEventPageAutoPublishGate(
    healthy({ linkedEvents: [evt({ hasSubcategory: false, hasImage: false })] }),
  );
  assert.equal(result.decision, 'PASS');
  assert.deepEqual(result.warnings.map((w) => w.code).sort(), ['MISSING_IMAGE', 'MISSING_SUBCATEGORY']);
});

test('rewrite modes: PASS stays optional in all three modes', () => {
  const pass = evaluateEventPageAutoPublishGate(healthy());
  assert.equal(resolveEventPageRewriteMode(pass, 'publish_as_is').allowed, true);
  assert.equal(resolveEventPageRewriteMode(pass, 'rewrite_before_publish').allowed, true);
  assert.equal(resolveEventPageRewriteMode(pass, 'publish_then_rewrite').required, false);

  const weak = evaluateEventPageAutoPublishGate(
    healthy({ linkedEvents: [evt({ descriptionLength: 50, sourceDescription: 'Мало' })] }),
  );
  assert.equal(weak.rewrite.mode, 'rewrite_before_publish');
  assert.equal(weak.rewrite.required, true);
});

test('helpers: text length, clip, session status', () => {
  assert.equal(plainReadinessTextLength('<p>Привет <b>мир</b></p>'), 'Привет мир'.length);
  assert.equal(isSellBlockedSessionStatus('WIDGET_BLOCKED'), true);
  assert.equal(isSellBlockedSessionStatus('active'), false);
  const clipped = clipSourceSummary('слово '.repeat(200));
  assert.ok(clipped.length <= 600);
  assert.ok(clipped.endsWith('…'));
});


test('risk A: sellable sessions on a hidden member do not make the page sellable', () => {
  const hiddenCarriesSessions = evaluateEventPageAutoPublishGate(healthy({
    linkedEvents: [
      evt({ id: 'evt-1', futureSellable: 0, future: 0, activeOffers: 0 }),
      evt({ id: 'evt-2', status: 'HIDDEN', futureSellable: 5, future: 5, activeOffers: 4 }),
    ],
    sessionsFutureSellable: 5,
    sessionsFuture: 5,
    activeOffers: 4,
  }));
  assert.equal(hiddenCarriesSessions.decision, 'EXCLUDE');
  assert.equal(hiddenCarriesSessions.exclusion, 'recomputable');
  assert.ok(hiddenCarriesSessions.reasons.some((r) => r.code === 'SELLABLE_SESSIONS_NOT_ON_PUBLISHED_MEMBER'));
});

test('risk A: sellable sessions on a READY member make the page sellable', () => {
  const readyCarriesSessions = evaluateEventPageAutoPublishGate(healthy({
    linkedEvents: [
      evt({ id: 'evt-1', futureSellable: 0, future: 0, activeOffers: 0 }),
      evt({ id: 'evt-2', futureSellable: 2, future: 2, activeOffers: 1 }),
    ],
    sessionsFutureSellable: 2,
    sessionsFuture: 2,
    activeOffers: 1,
  }));
  assert.equal(readyCarriesSessions.decision, 'PASS');
});

test('risk A: offers come from published members only', () => {
  const offersOnlyHidden = evaluateEventPageAutoPublishGate(healthy({
    linkedEvents: [
      evt({ id: 'evt-1', futureSellable: 1, future: 1, activeOffers: 0 }),
      evt({ id: 'evt-2', status: 'HIDDEN', futureSellable: 1, future: 1, activeOffers: 3 }),
    ],
    sessionsFutureSellable: 2,
    sessionsFuture: 2,
    activeOffers: 3,
  }));
  assert.equal(offersOnlyHidden.decision, 'HOLD');
  assert.ok(offersOnlyHidden.reasons.some((r) => r.code === 'MISSING_PURCHASE_ENTRY'));
});

