import assert from 'node:assert/strict';
import test from 'node:test';

import { LandingSitemapUnavailableError } from './landing-sitemap-gate.ts';
import { buildStaticSitemapChunk, listIntentSitemapCandidatePaths } from './sitemap-data.ts';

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
