import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decideLandingHtmlIndexability,
  hasRenderedHeading,
  isIndexRobots,
  readCanonicalHref,
  readRobotsMeta,
} from './landing-html-indexability.ts';

/**
 * Sitemap contract from DOT (2026-12-22): the decision for a landing URL must
 * follow the HTML the site actually serves. These fixtures mirror the markup
 * the origin returns for the six audit URLs and a healthy counterexample.
 */

function pageHtml(input: { robots?: string; canonical?: string; h1?: string }): string {
  const head = [
    '<!DOCTYPE html><html lang="ru"><head><meta charSet="utf-8"/>',
    input.robots != null ? `<meta name="robots" content="${input.robots}"/>` : '',
    input.canonical != null ? `<link rel="canonical" href="${input.canonical}"/>` : '',
    '<title>t</title></head><body><main>',
  ].join('');
  const body = input.h1 === undefined ? '' : `<h1 class="font-display">${input.h1}</h1>`;
  return `${head}${body}</main></body></html>`;
}

test('served noindex HTML of the six audit URLs is never indexable', () => {
  const six = [
    '/aktivnyj-otdyh',
    '/vypusknye',
    '/improv-i-tribyut/ekaterinburg',
    '/novyj-god/moscow',
    '/kontserty/moscow',
    '/detyam-i-semyam/moscow',
  ];
  for (const path of six) {
    const verdict = decideLandingHtmlIndexability({
      path,
      html: pageHtml({ robots: 'noindex, follow', canonical: `https://daibilet.ru${path}`, h1: 'Заголовок' }),
    });
    assert.equal(verdict.status, 'noindex', path);
    assert.equal(verdict.reason, 'robots-noindex', path);
  }
});

test('healthy indexable counterexample stays indexable', () => {
  const verdict = decideLandingHtmlIndexability({
    path: '/kontserty/moscow',
    html: pageHtml({
      robots: 'index, follow',
      canonical: 'https://daibilet.ru/kontserty/moscow',
      h1: 'Концерты в Москве: афиша, расписание и билеты',
    }),
  });
  assert.equal(verdict.status, 'indexable');
  assert.equal(verdict.reason, 'index');
  assert.equal(verdict.canonicalPath, '/kontserty/moscow');
  assert.equal(verdict.robots, 'index, follow');
});

test('missing or foreign canonical fails closed', () => {
  assert.equal(
    decideLandingHtmlIndexability({
      path: '/rechnye-progulki',
      html: pageHtml({ robots: 'index, follow', h1: 'Речные прогулки' }),
    }).reason,
    'missing-canonical',
  );
  assert.equal(
    decideLandingHtmlIndexability({
      path: '/rechnye-progulki',
      html: pageHtml({ robots: 'index, follow', canonical: 'https://daibilet.ru/rechnye-progulki/moscow', h1: 'Речные прогулки' }),
    }).reason,
    'canonical-mismatch',
  );
});

test('robots parsing handles attribute order, case and practical directives', () => {
  assert.equal(readRobotsMeta('<meta content="noindex, follow" name="robots">'), 'noindex, follow');
  assert.equal(readRobotsMeta('<META NAME="Robots" CONTENT="index,follow">'), 'index,follow');
  assert.equal(readRobotsMeta('<meta name="description" content="x">'), null);
  assert.equal(isIndexRobots('index, follow'), true);
  assert.equal(isIndexRobots('index,follow'), true);
  assert.equal(isIndexRobots('noindex, follow'), false);
  assert.equal(isIndexRobots('none'), false);
  assert.equal(isIndexRobots('noindex, nofollow'), false);
  assert.equal(isIndexRobots(''), false);
});

test('canonical parsing reads only rel=canonical links', () => {
  assert.equal(
    readCanonicalHref('<link rel="alternate" href="/x"><link rel="canonical" href="https://daibilet.ru/y"/>'),
    'https://daibilet.ru/y',
  );
  assert.equal(readCanonicalHref('<link rel="stylesheet" href="/a.css">'), null);
});

test('a page without a rendered H1 shell is not indexable', () => {
  assert.equal(hasRenderedHeading('<h1 class="a">Поехали</h1>'), true);
  assert.equal(hasRenderedHeading('<h1 class="a">  <span></span> </h1>'), false);
  assert.equal(hasRenderedHeading('<div>no heading</div>'), false);
  const verdict = decideLandingHtmlIndexability({
    path: '/rechnye-progulki',
    html: pageHtml({ robots: 'index, follow', canonical: 'https://daibilet.ru/rechnye-progulki' }),
  });
  assert.equal(verdict.status, 'noindex');
  assert.equal(verdict.reason, 'missing-h1');
});

test('a trailing slash on canonical or path does not create a false mismatch', () => {
  const verdict = decideLandingHtmlIndexability({
    path: '/rechnye-progulki/',
    html: pageHtml({ robots: 'index, follow', canonical: 'https://daibilet.ru/rechnye-progulki/', h1: 'Речные прогулки' }),
  });
  assert.equal(verdict.status, 'indexable');
});
