import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decideLandingHtmlIndexability,
  hasRenderedHeading,
  isIndexRobots,
  isIndexRobotsList,
  readCanonicalHref,
  readRobotsMeta,
  readRobotsMetas,
} from './landing-html-indexability.ts';

/**
 * Sitemap contract from DOT / independent QA (2026-12-22): the decision for a
 * landing URL must follow the HTML the site actually serves — including the
 * canonical origin and every `robots` meta tag.
 */

const ORIGIN = 'https://daibilet.ru';

function pageHtml(input: { robots?: string | string[]; canonical?: string; h1?: string }): string {
  const robots = Array.isArray(input.robots) ? input.robots : input.robots != null ? [input.robots] : [];
  const head = [
    '<!DOCTYPE html><html lang="ru"><head><meta charSet="utf-8"/>',
    ...robots.map((value) => `<meta name="robots" content="${value}"/>`),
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
      origin: ORIGIN,
      html: pageHtml({ robots: 'noindex, follow', canonical: `${ORIGIN}${path}`, h1: 'Заголовок' }),
    });
    assert.equal(verdict.status, 'noindex', path);
    assert.equal(verdict.reason, 'robots-noindex', path);
  }
});

test('healthy indexable counterexample stays indexable', () => {
  const verdict = decideLandingHtmlIndexability({
    path: '/kontserty/moscow',
    origin: ORIGIN,
    html: pageHtml({
      robots: 'index, follow',
      canonical: `${ORIGIN}/kontserty/moscow`,
      h1: 'Концерты в Москве: афиша, расписание и билеты',
    }),
  });
  assert.equal(verdict.status, 'indexable');
  assert.equal(verdict.reason, 'index');
  assert.equal(verdict.canonicalPath, '/kontserty/moscow');
  assert.equal(verdict.robots, 'index, follow');
});

test('QA: a canonical on a foreign origin with the same path is not self-canonical', () => {
  const verdict = decideLandingHtmlIndexability({
    path: '/rechnye-progulki',
    origin: ORIGIN,
    html: pageHtml({
      robots: 'index, follow',
      canonical: 'https://evil.example/rechnye-progulki',
      h1: 'Речные прогулки',
    }),
  });
  assert.equal(verdict.status, 'noindex');
  assert.equal(verdict.reason, 'canonical-origin-mismatch');

  const wrongScheme = decideLandingHtmlIndexability({
    path: '/rechnye-progulki',
    origin: ORIGIN,
    html: pageHtml({
      robots: 'index, follow',
      canonical: 'http://daibilet.ru/rechnye-progulki',
      h1: 'Речные прогулки',
    }),
  });
  assert.equal(wrongScheme.reason, 'canonical-origin-mismatch');
});

test('QA: a second robots meta with noindex wins over an earlier index tag', () => {
  const verdict = decideLandingHtmlIndexability({
    path: '/rechnye-progulki',
    origin: ORIGIN,
    html: pageHtml({
      robots: ['index, follow', 'noindex'],
      canonical: `${ORIGIN}/rechnye-progulki`,
      h1: 'Речные прогулки',
    }),
  });
  assert.equal(verdict.status, 'noindex');
  assert.equal(verdict.reason, 'robots-noindex');
  assert.equal(verdict.robots, 'index, follow, noindex');

  const reversed = decideLandingHtmlIndexability({
    path: '/rechnye-progulki',
    origin: ORIGIN,
    html: pageHtml({
      robots: ['noindex', 'index, follow'],
      canonical: `${ORIGIN}/rechnye-progulki`,
      h1: 'Речные прогулки',
    }),
  });
  assert.equal(reversed.status, 'noindex');
});

test('missing or foreign canonical path fails closed', () => {
  assert.equal(
    decideLandingHtmlIndexability({
      path: '/rechnye-progulki',
      origin: ORIGIN,
      html: pageHtml({ robots: 'index, follow', h1: 'Речные прогулки' }),
    }).reason,
    'missing-canonical',
  );
  assert.equal(
    decideLandingHtmlIndexability({
      path: '/rechnye-progulki',
      origin: ORIGIN,
      html: pageHtml({ robots: 'index, follow', canonical: `${ORIGIN}/rechnye-progulki/moscow`, h1: 'Речные прогулки' }),
    }).reason,
    'canonical-mismatch',
  );
});

test('robots parsing handles attribute order, case and practical directives', () => {
  assert.equal(readRobotsMeta('<meta content="noindex, follow" name="robots">'), 'noindex, follow');
  assert.equal(readRobotsMeta('<META NAME="Robots" CONTENT="index,follow">'), 'index,follow');
  assert.equal(readRobotsMeta('<meta name="description" content="x">'), null);
  assert.deepEqual(
    readRobotsMetas('<meta name="robots" content="index"><meta name="robots" content="noindex">'),
    ['index', 'noindex'],
  );
  assert.equal(isIndexRobots('index, follow'), true);
  assert.equal(isIndexRobots('index,follow'), true);
  assert.equal(isIndexRobots('noindex, follow'), false);
  assert.equal(isIndexRobots('none'), false);
  assert.equal(isIndexRobots('noindex, nofollow'), false);
  assert.equal(isIndexRobots(''), false);
  assert.equal(isIndexRobotsList([]), false);
  assert.equal(isIndexRobotsList(['index', 'noindex']), false);
  assert.equal(isIndexRobotsList(['index, follow', 'all']), true);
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
    origin: ORIGIN,
    html: pageHtml({ robots: 'index, follow', canonical: `${ORIGIN}/rechnye-progulki` }),
  });
  assert.equal(verdict.status, 'noindex');
  assert.equal(verdict.reason, 'missing-h1');
});

test('a trailing slash on canonical or path does not create a false mismatch', () => {
  const verdict = decideLandingHtmlIndexability({
    path: '/rechnye-progulki/',
    origin: ORIGIN,
    html: pageHtml({ robots: 'index, follow', canonical: `${ORIGIN}/rechnye-progulki/`, h1: 'Речные прогулки' }),
  });
  assert.equal(verdict.status, 'indexable');
});

test('QA: a canonical with another query or hash is not self-canonical', () => {
  for (const canonical of [
    `${ORIGIN}/rechnye-progulki?page=2`,
    `${ORIGIN}/rechnye-progulki?utm_source=vk`,
    `${ORIGIN}/rechnye-progulki#faq`,
  ]) {
    const verdict = decideLandingHtmlIndexability({
      path: '/rechnye-progulki',
      origin: ORIGIN,
      html: pageHtml({ robots: 'index, follow', canonical, h1: 'Речные прогулки' }),
    });
    assert.equal(verdict.status, 'noindex', canonical);
    assert.equal(verdict.reason, 'canonical-query-mismatch', canonical);
  }
});
