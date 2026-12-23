import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { buildLandingSitemapV2 } from './landing-sitemap-v2.ts';
import { assertSitemapNoindexInvariant } from './sitemap-data.ts';

/**
 * Audit 2026-12-22 (docs/reports/2026/ideas-section-audit-2026-12-22.md, D2):
 * six URLs sat in public sitemaps while their rendered HTML carried
 * `noindex, follow`. The invariant existed only for `/events` and venues, so a
 * landing URL could be emitted no matter what the indexability resolver said.
 */

const WEB_ROOT = path.resolve(__dirname, '../..');

test('v2 landing sitemap emits only indexable paths and records every decision', async () => {
  const result = await buildLandingSitemapV2([
    {
      landingSlug: 'concerts-genre',
      loadCandidates: async () => [
        { citySlug: null, offers: 20 },
        { citySlug: 'moscow', offers: 7 },
        { citySlug: 'ufa', offers: 2 },
        // Kazan has an editorial listing text, which lifts the six-offer threshold.
        { citySlug: 'kazan', offers: 2 },
      ],
    },
  ]);

  assert.deepEqual(result.paths.slice().sort(), ['/kontserty', '/kontserty/kazan', '/kontserty/moscow']);
  assert.equal(result.decisions.get('/kontserty'), true);
  assert.equal(result.decisions.get('/kontserty/moscow'), true);
  assert.equal(result.decisions.get('/kontserty/kazan'), true);
  assert.equal(result.decisions.get('/kontserty/ufa'), false);
});

test('v2 landing sitemap keeps a zero-offer thematic landing out of the map', async () => {
  const result = await buildLandingSitemapV2([
    {
      landingSlug: 'new-year',
      loadCandidates: async () => [{ citySlug: null, offers: 0 }],
    },
  ]);

  assert.deepEqual(result.paths, []);
  assert.equal(result.decisions.get('/novyj-god'), false);
});

test('sitemap invariant rejects a landing URL resolved as noindex', () => {
  const sixFromAudit: Array<[string, string]> = [
    ['/aktivnyj-otdyh', '/aktivnyj-otdyh'],
    ['/vypusknye', '/vypusknye'],
    ['/improv-i-tribyut/ekaterinburg', '/improv-i-tribyut/ekaterinburg'],
    ['/novyj-god/moscow', '/novyj-god/moscow'],
    ['/kontserty/moscow', '/kontserty/moscow'],
    ['/detyam-i-semyam/moscow', '/detyam-i-semyam/moscow'],
  ];
  const verification = (path: string, decision: boolean) => ({
    landingDecisions: new Map([[path, decision]]),
    landingPaths: new Set([path]),
  });

  for (const [urlPath, decisionPath] of sixFromAudit) {
    assert.throws(
      () =>
        assertSitemapNoindexInvariant(
          [{ url: `https://daibilet.ru${urlPath}` }],
          undefined,
          verification(decisionPath, false),
        ),
      /noindex landing URL/,
      `${urlPath} must not be emitted while the resolver says noindex`,
    );
  }
});

test('sitemap invariant rejects an unverified landing URL', () => {
  assert.throws(
    () =>
      assertSitemapNoindexInvariant(
        [{ url: 'https://daibilet.ru/rechnye-progulki' }],
        undefined,
        { landingDecisions: new Map(), landingPaths: new Set(['/rechnye-progulki']) },
      ),
    /noindex landing URL/,
  );
});

test('sitemap invariant accepts a landing URL with an indexable decision', () => {
  assert.doesNotThrow(() =>
    assertSitemapNoindexInvariant(
      [{ url: 'https://daibilet.ru/rechnye-progulki' }],
      undefined,
      { landingDecisions: new Map([['/rechnye-progulki', true]]), landingPaths: new Set(['/rechnye-progulki']) },
    ),
  );
});

test('landing sitemap reads the landing DTO through the page data-cache contract', () => {
  const sitemapSource = fs.readFileSync(path.join(WEB_ROOT, 'src/lib/sitemap-data.ts'), 'utf8');
  const routeSource = fs.readFileSync(path.join(WEB_ROOT, 'src/server/landing-route-page.tsx'), 'utf8');
  const landingPageSource = fs.readFileSync(path.join(WEB_ROOT, 'src/server/landing-page.ts'), 'utf8');

  // Same DTO cache entry for the page and for the sitemap: any other revalidate
  // value (or a bare `no-store` read) splits the data and lets the sitemap
  // decide from fresher offers than the cached page HTML.
  assert.match(landingPageSource, /export const LANDING_ROUTE_REVALIDATE_SECONDS = 3600;/);
  assert.equal(
    /fetchLandingPageDto\(slug\)/.test(sitemapSource),
    false,
    'sitemap must not read the landing DTO without the shared revalidate option',
  );
  const sitemapFetches = sitemapSource.match(/fetchLandingPageDto\([^)]*\)/g) || [];
  assert.ok(sitemapFetches.length >= 1, 'expected the shared landing DTO read in the legacy chunk');
  for (const call of sitemapFetches) {
    assert.match(call, /revalidateSeconds:\s*LANDING_ROUTE_REVALIDATE_SECONDS/, `${call} uses another cache contract`);
  }

  assert.equal(/revalidateSeconds:\s*3600/.test(routeSource), false);
  assert.match(routeSource, /revalidateSeconds:\s*LANDING_ROUTE_REVALIDATE_SECONDS/);
  assert.match(routeSource, /export const revalidate = 3600;/);
});

test('sitemap chunks pass landing verification to the noindex invariant', () => {
  const sitemapSource = fs.readFileSync(path.join(WEB_ROOT, 'src/lib/sitemap-data.ts'), 'utf8');
  assert.match(sitemapSource, /assertSitemapNoindexInvariant\(entries, undefined, landingVerification\)/);
  assert.match(sitemapSource, /case 'landings': \{/);
  assert.match(sitemapSource, /case 'landings-v2': \{/);
  assert.match(sitemapSource, /let landingVerification:/);
  // All three landing-bearing chunks go through the served-HTML gate.
  const gatedChunks = sitemapSource.match(/gateLandingPaths\(/g) || [];
  assert.ok(gatedChunks.length >= 3, `expected the gate in static, landings and landings-v2, got ${gatedChunks.length}`);
});
