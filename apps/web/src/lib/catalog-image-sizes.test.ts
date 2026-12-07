import assert from 'node:assert/strict';
import test from 'node:test';
import nextConfig, { resolveImageOptimizerFormats } from '../../next.config.ts';
import { shouldBypassNextImageOptimizer } from './remote-image-bypass.ts';

import {
  AFFICHE_IMAGE_QUALITY,
  AFFICHE_POSTER_SIZES,
  BLOG_LISTING_CARD_SIZES,
  BLOG_LISTING_IMAGE_QUALITY,
  CARD_IMAGE_QUALITY,
  CATALOG_EVENT_CARD_SIZES,
  CATALOG_IMAGE_QUALITY,
} from './catalog-image-sizes.ts';

test('catalog eventCard sizes match multi-column grid (not 100vw on mobile)', () => {
  assert.equal(CATALOG_IMAGE_QUALITY, 80);
  assert.equal(CARD_IMAGE_QUALITY, 88);
  assert.equal(AFFICHE_IMAGE_QUALITY, 95);
  assert.ok(AFFICHE_IMAGE_QUALITY >= CARD_IMAGE_QUALITY);
  assert.match(AFFICHE_POSTER_SIZES, /828px/);
  assert.match(CATALOG_EVENT_CARD_SIZES, /50vw/);
  assert.match(CATALOG_EVENT_CARD_SIZES, /480px/);
  assert.equal(/100vw/.test(CATALOG_EVENT_CARD_SIZES), false);
});

test('blog listing budget prefers lean quality and multi-col sizes', () => {
  assert.equal(BLOG_LISTING_IMAGE_QUALITY, 70);
  assert.ok(BLOG_LISTING_IMAGE_QUALITY < CARD_IMAGE_QUALITY);
  assert.match(BLOG_LISTING_CARD_SIZES, /50vw/);
  assert.match(BLOG_LISTING_CARD_SIZES, /33vw/);
});

test('image optimizer codec profile defaults to AVIF compatibility and opts into WebP-only', () => {
  assert.deepEqual(resolveImageOptimizerFormats(undefined), ['image/avif', 'image/webp']);
  assert.deepEqual(resolveImageOptimizerFormats(''), ['image/avif', 'image/webp']);
  assert.deepEqual(resolveImageOptimizerFormats('unknown'), ['image/avif', 'image/webp']);
  assert.deepEqual(resolveImageOptimizerFormats('webp-only'), ['image/webp']);
  assert.deepEqual(
    nextConfig.images?.formats,
    resolveImageOptimizerFormats(process.env.DAIBILET_IMAGE_FORMAT_PROFILE),
  );
});

test('changing codec does not invalidate image dimensions, qualities or remote optimization', () => {
  assert.deepEqual(nextConfig.images?.deviceSizes, [640, 750, 828, 1080, 1200, 1920]);
  assert.deepEqual(nextConfig.images?.imageSizes, [64, 96, 128, 256, 320, 384, 480]);
  assert.deepEqual(nextConfig.images?.qualities, [70, 75, 80, 85, 88, 90, 92, 95]);
  assert.equal(nextConfig.images?.minimumCacheTTL, 604800);
  assert.notEqual(nextConfig.images?.unoptimized, true);
  const source = 'https://ticketscloud-prod.storage.yandexcloud.net/sample.jpg';
  assert.equal(shouldBypassNextImageOptimizer(source), false);
  assert.ok(nextConfig.images?.remotePatterns?.some(
    (pattern) => pattern.hostname === new URL(source).hostname,
  ));
});
