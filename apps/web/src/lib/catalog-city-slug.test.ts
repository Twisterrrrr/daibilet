import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { resolveCatalogCityApiSlugFromDto } from './catalog-city-slug.ts';
import { cityLookupSlug } from './routes.ts';
import { resolveCatalogCityApiSlug } from '../server/city-catalog-slug.ts';
import type { CityDtoLoad } from '../server/cached-city-data.ts';

/**
 * Audit 2026-12-22 (D1): eleven indexable `/podborki/{intent}/{city}` pages were
 * empty because the web layer sent the public URL slug (`moscow`,
 * `saint-petersburg`, `nizhny-novgorod`) to `/api/public/events?city=`, which
 * matches stored destination slugs (`moskva`, `sankt-peterburg`,
 * `nizhniy-novgorod`) and therefore returned zero rows.
 */

const WEB_ROOT = path.resolve(__dirname, '../..');

function ok(slug: string): CityDtoLoad {
  return { kind: 'ok', payload: { city: { slug, name: slug, type: 'city' } } } as unknown as CityDtoLoad;
}

test('city DTO slug wins over the public URL spelling', () => {
  assert.equal(resolveCatalogCityApiSlugFromDto('moscow', 'moskva'), 'moskva');
  assert.equal(resolveCatalogCityApiSlugFromDto('saint-petersburg', 'sankt-peterburg'), 'sankt-peterburg');
  assert.equal(resolveCatalogCityApiSlugFromDto('nizhny-novgorod', 'nizhniy-novgorod'), 'nizhniy-novgorod');
  assert.equal(resolveCatalogCityApiSlugFromDto('kazan', 'kazan'), 'kazan');
});

test('reviewed alias table is the fallback when the city DTO has no slug', () => {
  assert.equal(resolveCatalogCityApiSlugFromDto('nizhny-novgorod', null), 'nizhniy-novgorod');
  assert.equal(resolveCatalogCityApiSlugFromDto('moscow', ''), cityLookupSlug('moscow'));
  assert.equal(resolveCatalogCityApiSlugFromDto('saint-petersburg', undefined), cityLookupSlug('saint-petersburg'));
});

test('server resolver returns the catalog key from the city DTO', async () => {
  assert.equal(
    await resolveCatalogCityApiSlug('moscow', { loadCity: async () => ok('moskva') }),
    'moskva',
  );
  assert.equal(
    await resolveCatalogCityApiSlug('saint-petersburg', { loadCity: async () => ok('sankt-peterburg') }),
    'sankt-peterburg',
  );
  assert.equal(
    await resolveCatalogCityApiSlug('nizhny-novgorod', { loadCity: async () => ok('nizhniy-novgorod') }),
    'nizhniy-novgorod',
  );
});

test('server resolver falls back to the reviewed alias when the city is unavailable', async () => {
  assert.equal(
    await resolveCatalogCityApiSlug('nizhny-novgorod', { loadCity: async () => ({ kind: 'unavailable' }) }),
    'nizhniy-novgorod',
  );
  assert.equal(
    await resolveCatalogCityApiSlug('moscow', { loadCity: async () => ({ kind: 'miss' }) }),
    'moscow',
  );
  assert.equal(
    await resolveCatalogCityApiSlug('ufa', {
      loadCity: async () => {
        throw new Error('boom');
      },
    }),
    'ufa',
  );
});

test('intent city pages hand the catalog API the resolved city key', () => {
  const page = fs.readFileSync(path.join(WEB_ROOT, 'app/podborki/[intent]/[city]/page.tsx'), 'utf8');
  assert.match(page, /import \{ resolveCatalogCityApiSlug \} from '@\/server\/city-catalog-slug'/);
  const metadata = page.slice(0, page.indexOf('export default async function'));
  const metadataQueries = metadata.match(/parseCatalogPageQuery\([\s\S]*?\}\)/g) || [];
  assert.equal(metadataQueries.length, 1, 'metadata query');
  for (const call of metadataQueries) {
    assert.match(call, /city:\s*apiCitySlug \|\| citySlug/);
  }
  // QA 2026-12-24: the page body resolves the deep link (?date/page/sort)
  // through the shared resolver - with the same API city key, never the SEO slug.
  const body = page.slice(page.indexOf('export default async function'));
  assert.match(body, /resolveIntentCatalogQuery\(\{/);
  assert.match(body, /city:\s*apiCitySlug \|\| citySlug/);
  assert.ok(!body.includes('parseCatalogPageQuery('), 'page body must not build its own query: deep links would drift from the client');
  assert.match(page, /catalogCity=\{apiCitySlug \|\| citySlug\}/);
  // Public URL canon and redirects must stay on the SEO path slug.
  assert.match(page, /canonical: path/);
  assert.match(page, /const path = catalogIntentPath\(intent\.intent, citySlug\)/);
});

test('intent collection shell pins the resolved city for client refetches', () => {
  const view = fs.readFileSync(path.join(WEB_ROOT, 'src/components/IntentCollectionView.tsx'), 'utf8');
  assert.match(view, /catalogCity\?: string \| null;/);
  assert.match(view, /routeCity=\{catalogCity \|\| undefined\}/);
});

test('sitemap city offers are counted with the catalog city key', () => {
  const sitemap = fs.readFileSync(path.join(WEB_ROOT, 'src/lib/sitemap-data.ts'), 'utf8');
  assert.match(sitemap, /city:\s*citySlug \? await resolveCatalogCityApiSlug\(citySlug\) : undefined/);
});
