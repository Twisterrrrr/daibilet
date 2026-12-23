import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyLandingHtmlGate,
  assertLandingDecisionsCover,
  LandingSitemapUnavailableError,
  type LandingGateCandidate,
} from './landing-sitemap-gate.ts';
import type { LandingHtmlStatus } from './landing-html-indexability.ts';

const htmlMap = (entries: Array<[string, LandingHtmlStatus]>) =>
  new Map(entries.map(([path, status]) => [path, { status }]));

test('the six audit URLs with noindex HTML are dropped even when code says index', () => {
  const six = [
    '/aktivnyj-otdyh',
    '/vypusknye',
    '/improv-i-tribyut/ekaterinburg',
    '/novyj-god/moscow',
    '/kontserty/moscow',
    '/detyam-i-semyam/moscow',
  ];
  const candidates: LandingGateCandidate[] = [
    ...six.map((path) => ({ path, codeIndexable: true })),
    { path: '/rechnye-progulki', codeIndexable: true },
  ];
  const result = applyLandingHtmlGate(
    candidates,
    htmlMap([
      ...six.map((path) => [path, 'noindex'] as [string, LandingHtmlStatus]),
      ['/rechnye-progulki', 'indexable'],
    ]),
  );
  assert.deepEqual(result.paths, ['/rechnye-progulki']);
  assert.equal(result.decisions.get('/aktivnyj-otdyh'), false);
  assert.equal(result.decisions.get('/rechnye-progulki'), true);
  assert.equal(result.divergences.length, 6);
});

test('an indexable HTML page is never dropped just because the data count says noindex', () => {
  const result = applyLandingHtmlGate(
    [
      { path: '/kontserty/kazan', codeIndexable: false },
      { path: '/kontserty/ufa', codeIndexable: false },
    ],
    htmlMap([
      ['/kontserty/kazan', 'indexable'],
      ['/kontserty/ufa', 'noindex'],
    ]),
  );
  assert.deepEqual(result.paths, ['/kontserty/kazan']);
  assert.deepEqual(result.divergences, [
    { path: '/kontserty/kazan', codeIndexable: false, htmlStatus: 'indexable' },
  ]);
});

test('unavailable HTML fails the whole gate closed instead of shrinking the sitemap', () => {
  assert.throws(
    () =>
      applyLandingHtmlGate(
        [
          { path: '/rechnye-progulki', codeIndexable: true },
          { path: '/avtobusnye-ekskursii', codeIndexable: true },
        ],
        htmlMap([
          ['/rechnye-progulki', 'indexable'],
          ['/avtobusnye-ekskursii', 'unavailable'],
        ]),
      ),
    (error: unknown) =>
      error instanceof LandingSitemapUnavailableError && error.paths.includes('/avtobusnye-ekskursii'),
  );
});

test('a candidate without a verification result is treated as unavailable', () => {
  assert.throws(
    () => applyLandingHtmlGate([{ path: '/rechnye-progulki', codeIndexable: true }], new Map()),
    LandingSitemapUnavailableError,
  );
});

test('duplicate candidates collapse and trailing slashes normalise', () => {
  const result = applyLandingHtmlGate(
    [
      { path: '/rechnye-progulki/', codeIndexable: true },
      { path: '/rechnye-progulki', codeIndexable: false },
    ],
    htmlMap([['/rechnye-progulki', 'indexable']]),
  );
  assert.deepEqual(result.paths, ['/rechnye-progulki']);
  assert.equal(result.decisions.size, 1);
});

test('decision coverage rejects an emitted landing URL without a true decision', () => {
  const entries = [{ url: 'https://daibilet.ru/rechnye-progulki' }, { url: 'https://daibilet.ru/events' }];
  const landingPaths = new Set(['/rechnye-progulki']);
  assert.doesNotThrow(() =>
    assertLandingDecisionsCover(entries, new Map([['/rechnye-progulki', true]]), landingPaths),
  );
  assert.throws(
    () => assertLandingDecisionsCover(entries, new Map([['/rechnye-progulki', false]]), landingPaths),
    /noindex landing URL: .*rechnye-progulki/,
  );
  assert.throws(
    () => assertLandingDecisionsCover(entries, new Map(), landingPaths),
    /noindex landing URL/,
  );
  // Non-landing entries in the same chunk (static sitemap) are not inspected.
  assert.doesNotThrow(() =>
    assertLandingDecisionsCover(
      [{ url: 'https://daibilet.ru/help' }],
      new Map([['/rechnye-progulki', false]]),
      landingPaths,
    ),
  );
});
