import assert from 'node:assert/strict';
import test from 'node:test';

import { LandingSitemapUnavailableError } from './landing-sitemap-gate.ts';
import {
  buildLandingSitemapV2Chunk,
  buildLandingsSitemapChunk,
  buildStaticSitemapChunk,
  listIntentSitemapCandidatePaths,
} from './sitemap-data.ts';

const pathsOf = (entries: Array<{ url: string }>) => entries.map((item) => new URL(item.url).pathname);

test('intent candidates cover the national page, cities and /podborki/na-vyhodnye', () => {
  const candidates = listIntentSitemapCandidatePaths();
  assert.ok(candidates.includes('/podborki/na-vyhodnye'));
  assert.ok(candidates.includes('/podborki/na-vyhodnye/kazan'));
  assert.ok(candidates.includes('/podborki/besplatno/saint-petersburg'));
  assert.ok(candidates.includes('/podborki/skoro'));
});

test('static chunk lists only intents whose served HTML is indexable', async () => {
  const result = await buildStaticSitemapChunk({
    intentCandidates: [
      { path: '/podborki/na-vyhodnye', codeIndexable: true },
      { path: '/podborki/na-vyhodnye/kazan', codeIndexable: true },
      { path: '/podborki/segodnya-vecherom', codeIndexable: false },
    ],
    verifyLandingHtml: async () =>
      new Map([
        ['/podborki/na-vyhodnye', { status: 'indexable' as const }],
        ['/podborki/na-vyhodnye/kazan', { status: 'noindex' as const }],
        ['/podborki/segodnya-vecherom', { status: 'indexable' as const }],
      ]),
  });
  const paths = pathsOf(result.entries);
  assert.ok(paths.includes('/podborki/na-vyhodnye'));
  assert.equal(paths.includes('/podborki/na-vyhodnye/kazan'), false);
  // Data said noindex, HTML is indexable: the live page is kept.
  assert.ok(paths.includes('/podborki/segodnya-vecherom'));
  // Non-landing static entries are untouched.
  assert.ok(paths.includes('/events'));
  assert.ok(paths.includes('/podborki'));
  assert.equal(result.intentDecisions.get('/podborki/na-vyhodnye/kazan'), false);
});

test('static chunk fails closed when an intent page cannot be verified', async () => {
  await assert.rejects(
    () =>
      buildStaticSitemapChunk({
        intentCandidates: [{ path: '/podborki/na-vyhodnye', codeIndexable: true }],
        verifyLandingHtml: async () =>
          new Map([['/podborki/na-vyhodnye', { status: 'unavailable' as const }]]),
      }),
    LandingSitemapUnavailableError,
  );
});

test('QA: a partial catalog failure must not drop an indexable legacy landing before the HTML check', async () => {
  // Simulates `fetchLandingPageDto` returning null / throwing for every DTO read:
  // the candidate list must still come from the route tables and the served HTML
  // decides inclusion.
  const result = await buildLandingsSitemapChunk({
    legacyIndexable: async () => false,
    verifyLandingHtml: async (paths) =>
      new Map(
        paths.map((path) => [
          path,
          { status: (path === '/rechnye-progulki' ? 'indexable' : 'noindex') as 'indexable' | 'noindex' },
        ]),
      ),
  });
  const paths = pathsOf(result.entries);
  assert.ok(paths.includes('/rechnye-progulki'), 'indexable page lost while the catalog API was failing');
  assert.equal(paths.includes('/avtobusnye-ekskursii'), false, 'noindex HTML must stay out of the sitemap');
  assert.equal(result.decisions.get('/rechnye-progulki'), true);
  assert.equal(result.decisions.get('/avtobusnye-ekskursii'), false);
});

test('legacy chunk drops a page whose served HTML says noindex even when the catalog says index', async () => {
  const result = await buildLandingsSitemapChunk({
    legacyIndexable: async () => true,
    verifyLandingHtml: async (paths) =>
      new Map(
        paths.map((path) => [
          path,
          { status: (path === '/vypusknye' ? 'noindex' : 'indexable') as 'indexable' | 'noindex' },
        ]),
      ),
  });
  const paths = pathsOf(result.entries);
  assert.equal(paths.includes('/vypusknye'), false);
  assert.ok(paths.includes('/rechnye-progulki'));
});

test('legacy chunk fails closed when its HTML verification is unavailable', async () => {
  await assert.rejects(
    () =>
      buildLandingsSitemapChunk({
        legacyIndexable: async () => true,
        verifyLandingHtml: async (paths) =>
          new Map(paths.map((path) => [path, { status: 'unavailable' as const }])),
      }),
    LandingSitemapUnavailableError,
  );
});

test('QA: a failing thematic family fails the landings-v2 chunk closed instead of dropping its URLs', async () => {
  const verify = async (paths: readonly string[]) =>
    new Map(paths.map((path) => [path, { status: 'indexable' as const }]));
  await assert.rejects(
    () =>
      buildLandingSitemapV2Chunk({
        v2Providers: [
          { landingSlug: 'concerts-genre', loadCandidates: async () => [{ citySlug: null, offers: 20 }] },
          {
            landingSlug: 'family-kids',
            loadCandidates: async () => {
              throw new Error('catalog snapshot unavailable');
            },
          },
        ],
        verifyLandingHtml: verify,
      }),
    (error: unknown) =>
      error instanceof LandingSitemapUnavailableError &&
      error.paths.some((item) => item.includes('family-kids')),
  );
});

test('QA: a thematic family with no candidates also fails the chunk closed', async () => {
  await assert.rejects(
    () =>
      buildLandingSitemapV2Chunk({
        v2Providers: [
          { landingSlug: 'concerts-genre', loadCandidates: async () => [{ citySlug: null, offers: 20 }] },
          { landingSlug: 'new-year', loadCandidates: async () => [] },
        ],
        verifyLandingHtml: async (paths) =>
          new Map(paths.map((path) => [path, { status: 'indexable' as const }])),
      }),
    (error: unknown) =>
      error instanceof LandingSitemapUnavailableError && error.paths.some((item) => item.includes('new-year')),
  );
});

test('landings-v2 chunk keeps families together and drops only noindex HTML pages', async () => {
  const result = await buildLandingSitemapV2Chunk({
    v2Providers: [
      {
        landingSlug: 'concerts-genre',
        loadCandidates: async () => [
          { citySlug: null, offers: 20 },
          { citySlug: 'moscow', offers: 7 },
        ],
      },
    ],
    verifyLandingHtml: async (paths) =>
      new Map(
        paths.map((path) => [
          path,
          { status: (path === '/kontserty/moscow' ? 'noindex' : 'indexable') as 'indexable' | 'noindex' },
        ]),
      ),
  });
  const paths = pathsOf(result.entries);
  assert.ok(paths.includes('/kontserty'));
  assert.equal(paths.includes('/kontserty/moscow'), false);
});
