import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const WEB_ROOT = join(REPO_ROOT, 'apps', 'web');

/**
 * Narrow (city/venue/places) routes must resolve their data from city/places
 * indexes and prepared projections. They must never call the national full
 * catalog endpoint `/api/public/events` (which reads the full public DTO).
 */
const NARROW_WEB_MODULES = [
  'src/server/cached-city-data.ts',
  'src/server/cached-venue-data.ts',
  'src/server/cached-public-surfaces.ts',
  'app/cities/[slug]/page.tsx',
  'app/venues/[slug]/page.tsx',
  'app/locations/[slug]/page.tsx',
  'app/places/page.tsx',
  'app/places/c/[city]/page.tsx',
];

test('narrow city/venue/places web modules never call the full catalog endpoint', () => {
  const violations: string[] = [];
  for (const relative of NARROW_WEB_MODULES) {
    const path = join(WEB_ROOT, relative);
    assert.ok(existsSync(path), `narrow module missing: ${relative}`);
    const source = readFileSync(path, 'utf8');
    if (source.includes('/api/public/events')) {
      violations.push(`${relative}: references /api/public/events (full national catalog DTO)`);
    }
  }
  assert.deepEqual(
    violations,
    [],
    'Narrow routes must use prepared city/places indexes instead of the full catalog:\n' + violations.join('\n'),
  );
});

test('prepared events sitemap branch precedes the stock full-catalog builder in the chunk route', () => {
  const route = readFileSync(join(WEB_ROOT, 'app', 'sitemaps', '[chunk]', 'route.ts'), 'utf8');
  assert.ok(route.includes('preparedSitemapResponse'), 'chunk route must keep the prepared events sitemap branch');
  assert.ok(route.includes('DAIBILET_PREPARED_EVENTS_SITEMAP_DIR'), 'chunk route must read the prepared sitemap dir env');
  const eventsBranch = route.indexOf("chunk === 'events'");
  const stockBuilder = route.indexOf('buildSitemapChunkEntries(chunk)');
  assert.ok(eventsBranch >= 0, 'events prepared branch marker missing');
  assert.ok(stockBuilder >= 0, 'stock sitemap builder call missing');
  assert.ok(
    eventsBranch < stockBuilder,
    'events must be served by the prepared sitemap before the stock builder can read the full catalog',
  );
});
