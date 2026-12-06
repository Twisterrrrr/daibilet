import assert from 'node:assert/strict';
import test from 'node:test';
import { editorialSourceHash } from '../apps/backend/src/editorial-text.js';
import { mapRowsToProducts, selectBatchCandidates, toQueueCsv } from './build-active-rewrites-register.mjs';

function registryRow({ title = 'Актуальный заголовок', description = 'Исходный текст', ageLimit = '12+', marker } = {}) {
  return {
    eventPageId: 'page-1', eventId: 'event-1', pageSlug: 'stable-url', pageTitle: 'Страница',
    pageStatus: 'DRAFT', isIndexable: false, publishedAt: null, pageContent: { activeEditorialText: marker },
    pageSourceDescriptions: [{ eventIds: ['event-1'], title, description, ageLimit }],
    sourceEventCount: 1, sourceVariantCount: 1, eventCreatedAt: null, availability: { activeSlots: 1 },
    city: 'Санкт-Петербург', categoryTitle: 'Экскурсии', eventKind: 'EXCURSION',
    providers: ['TICKETSCLOUD'], hasCanonicalCandidateRoute: true,
  };
}

test('historical approved description-only rewrite stays approved despite absent title and age provenance', () => {
  const description = 'Исходный текст';
  const marker = { status: 'ACTIVE_EDITORIAL_REWRITE', sourceHash: editorialSourceHash(description) };
  const { entries, hashContractDiff } = mapRowsToProducts([registryRow({ title: 'New effective title', ageLimit: '18+', marker })], new Map(), new Set());
  assert.equal(entries[0].rewriteSourceHashVersion, 1, 'unversioned historical hashes are interpreted as v1');
  assert.equal(entries[0].sourceHashVersion, 2);
  assert.equal(entries[0].rewriteStatus, 'APPROVED');
  assert.equal(entries[0].sourceHashStatus, 'MATCH');
  assert.equal(entries[0].hasActiveRewriteMarker, true);
  assert.deepEqual(hashContractDiff, [{ eventPageId: 'page-1', slug: 'stable-url', oldRewriteStatus: 'NEEDS_REVIEW',
    newRewriteStatus: 'APPROVED', storedSourceHashVersion: 1, hashContractOnly: true }]);
});

test('a genuine historical source-description change becomes an actionable NEEDS_REVIEW', () => {
  const marker = { status: 'ACTIVE_EDITORIAL_REWRITE', sourceHash: editorialSourceHash('Old source text') };
  const { entries, hashContractDiff } = mapRowsToProducts([registryRow({ description: 'New source text', marker })], new Map(), new Set());
  const [entry] = entries;
  assert.equal(entry.rewriteStatus, 'NEEDS_REVIEW');
  assert.equal(entry.sourceHashStatus, 'SOURCE_CHANGED');
  assert.equal(entry.eligibleForRewrite, true);
  assert.deepEqual(selectBatchCandidates(entries, 10).map((item) => item.eventPageId), ['page-1']);
  assert.match(toQueueCsv(entries), /NEEDS_REVIEW/u);
  assert.deepEqual(hashContractDiff, [], 'a real description change remains NEEDS_REVIEW under both contracts');
});

test('versioned v2 approved rewrite compares against the canonical current hash', () => {
  const source = { title: 'Актуальный заголовок', description: 'Исходный текст', ageLimit: '12+' };
  const marker = { status: 'ACTIVE_EDITORIAL_REWRITE', sourceHash: editorialSourceHash(source), sourceHashVersion: 2 };
  const { entries } = mapRowsToProducts([registryRow({ ...source, marker })], new Map(), new Set());
  assert.equal(entries[0].rewriteStatus, 'APPROVED');
  assert.equal(entries[0].sourceHashStatus, 'MATCH');
});
