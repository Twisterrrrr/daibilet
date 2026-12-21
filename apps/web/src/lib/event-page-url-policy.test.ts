import assert from 'node:assert/strict';
import test from 'node:test';
import { LOW_SIGNAL_LEGACY, LOW_SIGNAL_STABLE, LOW_SIGNAL_LEGACY_PATH, lowSignalPilotSitemapSlug } from './low-signal-seo-pilot';

import { resolveEventPageUrlPolicy } from './event-page-url-policy';

test('legacy slot URL stays self-canonical and noindex after EventPage publication', () => {
  assert.deepEqual(resolveEventPageUrlPolicy({
    requestedSlug: 'tc-slot-id-old-title',
    eventCanonicalPath: '/events/tc-slot-id-old-title',
    fallbackPath: '/events/tc-slot-id-old-title',
    publishedEventPage: { slug: 'stable-event-page' },
    availability: 'AVAILABLE',
  }), {
    canonicalPath: '/events/tc-slot-id-old-title',
    hasPublishedStablePage: true,
    isLegacyAlias: true,
    noindex: true,
  });
});

test('the stable indexable EventPage URL keeps its own canonical and indexability', () => {
  assert.deepEqual(resolveEventPageUrlPolicy({
    requestedSlug: 'stable-event-page',
    eventCanonicalPath: '/events/legacy-event-id',
    fallbackPath: '/events/legacy-event-id',
    eventPageRoute: { slug: 'stable-event-page', published: true, isIndexable: true },
    publishedEventPage: { slug: 'stable-event-page' },
    availability: 'AVAILABLE',
  }), {
    canonicalPath: '/events/stable-event-page',
    hasPublishedStablePage: true,
    isLegacyAlias: false,
    noindex: false,
  });
});

test('stable EventPage draft route remains noindex until published', () => {
  assert.deepEqual(resolveEventPageUrlPolicy({
    requestedSlug: 'event-draft',
    fallbackPath: '/events/event-draft',
    eventPageRoute: { slug: 'event-draft', published: false, isIndexable: false },
    availability: 'AVAILABLE',
  }), {
    canonicalPath: '/events/event-draft',
    hasPublishedStablePage: false,
    isLegacyAlias: false,
    noindex: true,
  });
});

test('ended legacy event without a linked EventPage retains its previous noindex fallback', () => {
  assert.deepEqual(resolveEventPageUrlPolicy({
    requestedSlug: 'old-event-slug',
    eventCanonicalPath: '/events/old-event-slug',
    fallbackPath: '/events/old-event-slug',
    availability: 'ENDED',
  }), {
    canonicalPath: '/events/old-event-slug',
    hasPublishedStablePage: false,
    isLegacyAlias: false,
    noindex: true,
  });
});

test('new pending physical route retains its own canonical even if payload fallback shows a purchase sibling', () => {
  const props = {
    requestedSlug: 'physical-tc', eventCanonicalPath: '/events/other-slot',
    fallbackPath: '/events/other-slot', availability: 'AVAILABLE',
  } as const;
  assert.equal(resolveEventPageUrlPolicy(props).noindex, false);
  const pending = resolveEventPageUrlPolicy({ ...props, seoImportPending: true });
  assert.equal(pending.noindex, true);
  assert.equal(pending.canonicalPath, '/events/physical-tc');
  const historicalSibling = resolveEventPageUrlPolicy({
    ...props, seoImportPending: true,
    eventPageRoute: { slug: 'stable', published: true, isIndexable: true, historicalAlias: true },
  });
  assert.equal(historicalSibling.noindex, true);
  assert.equal(historicalSibling.canonicalPath, '/events/physical-tc');
  const stable = resolveEventPageUrlPolicy({
    ...props, requestedSlug: 'stable', seoImportPending: true,
    eventPageRoute: { slug: 'stable', published: true, isIndexable: true },
  });
  assert.equal(stable.noindex, false);
  assert.equal(stable.canonicalPath, '/events/stable');
});

const lowOld = {
  requestedSlug: LOW_SIGNAL_LEGACY,
  eventCanonicalPath: LOW_SIGNAL_LEGACY_PATH,
  fallbackPath: LOW_SIGNAL_LEGACY_PATH,
  availability: 'AVAILABLE',
};
const lowPublished = { ...lowOld, publishedEventPage: { slug: LOW_SIGNAL_STABLE } };

test('only the exact approved Low Signal old route retains its baseline indexability on publish', () => {
  assert.equal(resolveEventPageUrlPolicy(lowPublished, false).noindex, true);
  const before = resolveEventPageUrlPolicy(lowOld, true);
  const after = resolveEventPageUrlPolicy(lowPublished, true);
  assert.equal(before.noindex, false);
  assert.equal(after.noindex, before.noindex);
  assert.equal(after.canonicalPath, before.canonicalPath);
  assert.equal(after.hasPublishedStablePage, before.hasPublishedStablePage);
  assert.deepEqual(resolveEventPageUrlPolicy(lowOld, false), before);
});

test('stable Low Signal is noindex until published and gets its own canonical when eligible', () => {
  const draft = resolveEventPageUrlPolicy({
    ...lowOld, requestedSlug: LOW_SIGNAL_STABLE,
    eventPageRoute: { slug: LOW_SIGNAL_STABLE, published: false, isIndexable: false },
  }, true);
  assert.equal(draft.noindex, true);
  const live = resolveEventPageUrlPolicy({
    ...lowPublished, requestedSlug: LOW_SIGNAL_STABLE,
    eventPageRoute: { slug: LOW_SIGNAL_STABLE, published: true, isIndexable: true },
  }, true);
  assert.equal(live.noindex, false);
  assert.equal(live.canonicalPath, `/events/${LOW_SIGNAL_STABLE}`);
});

test('the exception cannot override mismatched association, ended event or explicit SEO denial', () => {
  const controls = [
    { ...lowPublished, requestedSlug: 'other-slot' },
    { ...lowPublished, publishedEventPage: { slug: 'another-page' } },
    { ...lowPublished, eventCanonicalPath: '/events/another-slot' },
    { ...lowPublished, availability: 'ENDED' },
    { ...lowPublished, availability: undefined },
    { ...lowPublished, eventPageRoute: { slug: LOW_SIGNAL_STABLE, published: true, isIndexable: false } },
  ];
  for (const row of controls) {
    assert.equal(resolveEventPageUrlPolicy(row, true).noindex, true);
  }
});

test('sitemap chooses the old key only for the exact Low Signal published pair; other keys never change', () => {
  const target = { slug: LOW_SIGNAL_LEGACY, id: 'retained-id', eventPageIndexableSlug: LOW_SIGNAL_STABLE };
  assert.equal(lowSignalPilotSitemapSlug(target, false), LOW_SIGNAL_STABLE);
  assert.equal(lowSignalPilotSitemapSlug(target, true), LOW_SIGNAL_LEGACY);
  for (const row of [
    { ...target, eventPageIndexableSlug: null },
    { ...target, slug: 'another-slot' },
    { ...target, eventPageIndexableSlug: 'another-stable' },
    { id: 'physical-id' },
  ]) assert.equal(lowSignalPilotSitemapSlug(row, true), lowSignalPilotSitemapSlug(row, false));
});

test('the Low Signal exception never overrides the pending-import SEO decision', () => {
  assert.equal(resolveEventPageUrlPolicy({ ...lowPublished, seoImportPending: true }, true).noindex, true);
  assert.equal(lowSignalPilotSitemapSlug({
    slug: LOW_SIGNAL_LEGACY,
    eventPageIndexableSlug: LOW_SIGNAL_STABLE,
    seoImportPending: true,
  }, true), LOW_SIGNAL_STABLE);
});
