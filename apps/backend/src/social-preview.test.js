import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { cleanImportedDescription } from './dto.js';
import { buildSocialPreviewForPath, isSocialPreviewAgent } from './social-preview.js';

const SEARCH_CRAWLERS = [
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)',
  'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Applebot/0.1',
];

const LINK_PREVIEW_CLIENTS = [
  'TelegramBot (like TwitterBot)',
  'facebookexternalhit/1.1',
  'Twitterbot/1.0',
  'Slackbot-LinkExpanding 1.0',
  'WhatsApp/2.23',
  'VKShare',
];

test('search crawlers stay on the full SSR route', () => {
  for (const userAgent of SEARCH_CRAWLERS) {
    assert.equal(isSocialPreviewAgent(userAgent), false, userAgent);
  }
});

test('link unfurl clients use the compact social preview route', () => {
  for (const userAgent of LINK_PREVIEW_CLIENTS) {
    assert.equal(isSocialPreviewAgent(userAgent), true, userAgent);
  }
});

test('event social preview uses the injected typed event builder', async () => {
  const db = { marker: 'test-db' };
  const event = {
    slug: 'moscow-event',
    title: 'Event title',
    seoTitle: 'Event share title',
    seoDescription: 'Event share description',
    description: 'Event body',
    canonicalPath: '/events/canonical-event',
    imageUrl: '/event.jpg',
  };
  let received = [];
  const preview = await buildSocialPreviewForPath(db, '/events/moscow-event', {
    buildPublicEvent: async (...args) => {
      received = args;
      return { event };
    },
  });

  assert.deepEqual(received, [db, 'moscow-event']);
  assert.equal(preview?.title, 'Event share title');
  assert.equal(preview?.description, 'Event share description');
  assert.equal(preview?.url, '/events/canonical-event');
  assert.equal(preview?.image, '/event.jpg');
});

test('venue social preview uses the injected typed venue builder', async () => {
  const db = { marker: 'test-db' };
  const venue = {
    slug: 'canonical-venue',
    name: 'Venue title',
    seoTitle: 'Venue share title: афиша и билеты на сегодня | Дайбилет',
    seoDescription: 'Venue share description',
    shortDescription: 'Venue short description',
    canonicalPath: '/locations/canonical-venue',
    heroImageUrl: '/venue.jpg',
  };
  let received = [];
  const preview = await buildSocialPreviewForPath(db, '/venues/requested-alias', {
    buildPublicVenue: async (...args) => {
      received = args;
      return { venue };
    },
  });

  assert.deepEqual(received, [db, 'requested-alias']);
  assert.equal(preview?.title, 'Venue share title: афиша и билеты на сегодня | Дайбилет');
  assert.equal(preview?.description, 'Venue share description');
  assert.equal(preview?.url, '/locations/canonical-venue');
  assert.equal(preview?.redirectPath, '/locations/canonical-venue');
  assert.equal(preview?.image, '/venue.jpg');
});

test('article social preview uses the injected typed article builder', async () => {
  const db = { marker: 'test-db' };
  const article = {
    slug: 'typed-article',
    title: 'Article title',
    seoTitle: 'Article SEO title',
    seoDescription: 'Колонка Автор: Полное описание статьи',
    excerpt: 'Excerpt',
    canonicalPath: '/blog/canonical-article',
    coverImageUrl: '/images/blog/article.jpg',
  };
  let received = [];
  const preview = await buildSocialPreviewForPath(db, '/blog/typed-article', {
    buildPublicArticlePage: async (...args) => {
      received = args;
      return { article };
    },
  });

  assert.deepEqual(received, [db, 'typed-article']);
  assert.equal(preview?.title, 'Article SEO title');
  assert.equal(preview?.description, 'Полное описание статьи');
  assert.equal(preview?.url, '/blog/canonical-article');
  assert.equal(preview?.image, '/images/blog/article-og.jpg');
});

test('legacy public event DTO can clean imported HTML at runtime', () => {
  assert.equal(
    cleanImportedDescription('<p>Первый&nbsp;абзац</p><script>alert(1)</script><div>Второй &amp; третий</div>'),
    'Первый абзац\nВторой & третий',
  );
  assert.equal(cleanImportedDescription('   '), null);
});

test('nginx user-agent map matches the application routing policy', async () => {
  const patch = await readFile(new URL('../../../deploy/nginx/patch-prod-nginx-social-preview.py', import.meta.url), 'utf8');
  assert.match(patch, /telegrambot/);
  assert.match(patch, /facebookexternalhit/);
  assert.doesNotMatch(patch, /googlebot/i);
  assert.doesNotMatch(patch, /yandex/i);
  assert.doesNotMatch(patch, /~\*\(bot\|/i);
});
