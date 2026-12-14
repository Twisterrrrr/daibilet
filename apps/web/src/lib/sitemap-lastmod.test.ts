import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  buildIndexableIntentSitemapPaths,
  coalesceStaticSitemapGeneration,
  collectVenueSitemapPages,
  cityPlacesSitemapPath,
  renderSitemapIndexXml,
  renderUrlsetXml,
  resolveSitemapLastModified,
  sitemapResponseHeaders,
  destinationPdpSitemapPath,
} from '@/lib/sitemap-data';
import { catalogIntentPath, listCatalogIntents } from '@/lib/catalog-intent-routes';
import { PRIORITY_LISTING_CITY_SLUGS } from '@/lib/landing-routes';
import { PODBORKI_SEO_PILOT_CITY_SLUGS, isPodborkiSeoPilotCitySlug } from '@/lib/podborki-city-seo';

// The pure helpers are tested through their own module: public-read only
// re-exports buildPublicEventFreshnessMap, not the row mapper.
import { freshnessMapFromRows, publicFreshnessSlug } from '@daibilet/backend/event-freshness';


/**
 * Every sitemap builder used to stamp `lastmod` with the build-time `new Date()`,
 * so all ~4k URLs claimed to change on every rebuild. A lastmod that always moves
 * is worse than an absent one: crawlers stop trusting the field, so real updates
 * stop earning the re-crawl.
 *
 * Unknown timestamps are omitted instead of being replaced by a build-time
 * value. Articles and events carry real timestamps; other DTOs do not yet.
 */
const WEB_ROOT = path.resolve(__dirname, '../..');
const REPO_ROOT = path.resolve(WEB_ROOT, '../..');

test('venue sitemap walks every API page instead of truncating at the 2,000-row dump cap', async () => {
  const calls: Array<[number, number]> = [];
  const payload = await collectVenueSitemapPages(async (page, limit) => {
    calls.push([page, limit]);
    if (page === 1) return { venues: [{ id: 'venue-1' }, { id: 'venue-2' }], total: 3, hasMore: true };
    return { venues: [{ id: 'venue-3' }], total: 3, hasMore: false };
  }, { pageSize: 2, maxVenues: 10 });

  assert.deepEqual(calls, [[1, 2], [2, 2]]);
  assert.deepEqual(payload.venues?.map((venue) => venue.id), ['venue-1', 'venue-2', 'venue-3']);
  assert.equal(payload.total, 3);
  assert.equal(payload.hasMore, false);
});

test('venue sitemap respects its configured maximum and stops requesting pages', async () => {
  const calls: number[] = [];
  const payload = await collectVenueSitemapPages(async (page) => {
    calls.push(page);
    return { venues: [{ id: `${page}-a` }, { id: `${page}-b` }, { id: `${page}-c` }], total: 9, hasMore: true };
  }, { pageSize: 3, maxVenues: 4 });

  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(payload.venues?.map((venue) => venue.id), ['1-a', '1-b', '1-c', '2-a']);
  assert.equal(payload.hasMore, true);
});

test('static sitemap skips invariant pilot reads but retains exact URL order and thresholds', async () => {
  const cities = [...new Set([...PRIORITY_LISTING_CITY_SLUGS, ...PODBORKI_SEO_PILOT_CITY_SLUGS])];
  for (const count of [0, 1, 5, 6]) {
    const calls: Array<[string, string | null]> = [];
    const actual = await buildIndexableIntentSitemapPaths(async (intent, city) => {
      calls.push([intent, city ?? null]);
      return count;
    });
    const expected = listCatalogIntents().flatMap(({ intent }) => [
      ...(count >= 6 ? [catalogIntentPath(intent)] : []),
      ...cities.filter((city) => count >= 6 || isPodborkiSeoPilotCitySlug(city))
        .map((city) => catalogIntentPath(intent, city)),
    ]);
    assert.deepEqual(actual, expected);
    assert.equal(calls.length, 20);
    assert.equal(calls.filter(([, city]) => city === null).length, 5);
    assert.ok(calls.every(([, city]) => city === null || !isPodborkiSeoPilotCitySlug(city)));
  }
});

test('stale sitemap count callbacks no longer fan out; one failure does not stop the queue', async () => {
  const { createSitemapCountReadQueue } = await import('../server/cached-catalog-data');
  let peak = 0;
  let active = 0;
  const run = async (enqueue: (key: string, task: () => Promise<number>) => Promise<number>) => {
    const work = Array.from({ length: 20 }, (_, index) => enqueue(String(index), async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active -= 1;
      if (index === 7) throw new Error('fixture HTTP failure');
      return index;
    }));
    const values = await Promise.allSettled(work);
    return { peak, values };
  };
  const before = await run((_key, task) => task());
  peak = 0;
  const after = await run(createSitemapCountReadQueue());
  assert.equal(before.peak, 20);
  assert.equal(after.peak, 1);
  const resultShape = (x: PromiseSettledResult<number>[]) => x.map((v) => v.status === 'fulfilled' ? v.value : v.reason.message);
  assert.deepEqual(resultShape(after.values), resultShape(before.values));
  assert.equal(after.values[19]?.status, 'fulfilled');
});

test('sitemap count refreshes coalesce by key and a failure can be retried', async () => {
  const { createSitemapCountReadQueue } = await import('../server/cached-catalog-data');
  const queue = createSitemapCountReadQueue();
  const first = queue('city:a', async () => { throw new Error('expired'); });
  assert.equal(queue('city:a', async () => 100), first);
  const another = queue('city:b', async () => 6);
  await assert.rejects(first, /expired/);
  assert.equal(await another, 6);
  assert.equal(await queue('city:a', async () => 7), 7);
});

test('static sitemap shares one active render and retains neither completed XML nor errors', async () => {
  let calls = 0;
  let finish!: (s: string) => void;
  const pending = new Promise<string>((resolve) => { finish = resolve; });
  const build = () => { calls += 1; return pending; };
  const parallel = Array.from({ length: 8 }, () => coalesceStaticSitemapGeneration(build));
  finish('first XML');
  assert.deepEqual(await Promise.all(parallel), Array(8).fill('first XML'));
  assert.equal(calls, 1);
  assert.equal(await coalesceStaticSitemapGeneration(async () => 'new XML'), 'new XML');
  const fail = coalesceStaticSitemapGeneration(async () => { throw new Error('failed generation'); });
  assert.equal(coalesceStaticSitemapGeneration(async () => 'unreachable'), fail);
  await assert.rejects(fail, /failed generation/);
  assert.equal(await coalesceStaticSitemapGeneration(async () => 'recovered'), 'recovered');
});

test('sitemap cache does not advertise a long stale window for changing catalogs', () => {
  // Runtime generation is still cached to protect the 22-page event query from
  // every crawler hit, but stale-while-revalidate used to preserve deleted URLs
  // for up to 24h after sync. Responses now advertise only a bounded s-maxage;
  // Nginx may still serve stale briefly while its single background refresh runs.
  assert.equal(sitemapResponseHeaders('events')['Cache-Control'], 'public, s-maxage=300');
  assert.equal(sitemapResponseHeaders('venues')['Cache-Control'], 'public, s-maxage=300');
  assert.equal(sitemapResponseHeaders('cities')['Cache-Control'], 'public, s-maxage=900');
  assert.equal(sitemapResponseHeaders('landings')['Cache-Control'], 'public, s-maxage=900');
  assert.equal(sitemapResponseHeaders('blog')['Cache-Control'], 'public, s-maxage=3600');
  assert.equal(sitemapResponseHeaders('static')['Cache-Control'], 'public, s-maxage=3600');
});

test('destination PDP sitemap path includes only the URL that remains canonical', () => {
  assert.equal(destinationPdpSitemapPath({
    title: 'Тверь', slug: 'tver', sourceSlug: null, canonicalPath: null,
  }), '/cities/tver');
  assert.equal(destinationPdpSitemapPath({
    title: 'Старая карточка', slug: 'old-town', sourceSlug: null, canonicalPath: '/cities/new-town',
  }), '/cities/new-town');
  assert.equal(destinationPdpSitemapPath({
    title: 'Внешний canonical', slug: 'external-canonical', sourceSlug: null, canonicalPath: 'https://example.com/cities/external-canonical',
  }), '/cities/external-canonical');
});

test('city places sitemap path is independent of the city PDP indexability', () => {
  assert.equal(cityPlacesSitemapPath('moskva', true), '/moscow/places');
  assert.equal(cityPlacesSitemapPath('perm', true), '/perm/places');
  assert.equal(cityPlacesSitemapPath('unreviewed-city', true), null);
  assert.equal(cityPlacesSitemapPath('moskva', false), '/places/c/moscow');
});

test('sitemap lastmod: uses a real updatedAt when present', () => {
  const real = '2026-03-14T08:30:00.000Z';
  assert.equal(resolveSitemapLastModified(real)?.toISOString(), real);
  assert.equal(resolveSitemapLastModified(new Date(real))?.toISOString(), real);
});

test('sitemap lastmod: missing or invalid freshness omits the tag', () => {
  assert.equal(resolveSitemapLastModified(null), undefined);
  assert.equal(resolveSitemapLastModified(undefined), undefined);
  assert.equal(resolveSitemapLastModified(''), undefined);
  assert.equal(resolveSitemapLastModified('not-a-date'), undefined);
  // A Date instance that is Invalid Date must not leak into the XML.
  assert.equal(resolveSitemapLastModified(new Date('nope')), undefined);
  const xml = renderUrlsetXml([{ url: 'https://daibilet.ru/venues/example', changeFrequency: 'weekly' }]);
  assert.doesNotMatch(xml, /<lastmod>/);
  assert.doesNotMatch(renderSitemapIndexXml(), /<lastmod>/);
});

test('sitemap lastmod: blog builder threads the real article updatedAt', () => {
  const source = fs.readFileSync(path.join(WEB_ROOT, 'src/lib/sitemap-data.ts'), 'utf8');
  assert.match(source, /entry\(\s*`\/blog\/\$\{[^}]+\}`,\s*'weekly',\s*0\.6,\s*article\.updatedAt,?\s*\)/);
});

test('sitemap lastmod: backend selects and maps article updatedAt', () => {
  const dto = fs.readFileSync(path.join(REPO_ROOT, 'apps/backend/src/dto.js'), 'utf8');
  // The list query must select the column, not only order by it.
  const listQuery = dto.slice(dto.indexOf('export async function buildPublicArticlesList'));
  const selectEnd = listQuery.indexOf('from "Article"');
  assert.match(listQuery.slice(0, selectEnd), /a\."updatedAt",/);
  // ...and the row mapper must surface it as an ISO string.
  assert.match(dto, /updatedAt: row\.updatedAt \? new Date\(row\.updatedAt\)\.toISOString\(\) : null/);
});

/**
 * Events carry no `updatedAt` in their public DTO, so the map in
 * public-event-freshness.ts is a separate, deliberately trivial query. The trap is
 * the key: the database stores Cyrillic slugs while the catalog DTO and the
 * sitemap publish the transliterated form. Patch fc8a20407 was rejected for
 * keying on the raw Cyrillic slug - every lookup missed and lastmod silently
 * fell back to the build timestamp. The rows below are the real shapes from prod.
 */
test('sitemap lastmod: Cyrillic database slug resolves to the Latin sitemap key', () => {
  const map = freshnessMapFromRows([
    { slug: 'живопись-гуашь-6a9d47f6e00716a8519dceba', updatedAt: '2026-03-14T08:30:00.000Z' },
  ]);
  assert.equal(
    map.get('zhivopis-guash-6a9d47f6e00716a8519dceba')?.toISOString(),
    '2026-03-14T08:30:00.000Z',
  );
});

test('sitemap lastmod: a Latin slug keys onto itself untouched', () => {
  // Shape taken from /api/public/events on 30.09.
  assert.equal(
    publicFreshnessSlug('razvodnye-mosty-peterburga-s-borta-teplohoda-6a78a2b3e0f6a901eee53523'),
    'razvodnye-mosty-peterburga-s-borta-teplohoda-6a78a2b3e0f6a901eee53523',
  );
});

test('sitemap lastmod: the newest duplicate row wins', () => {
  const map = freshnessMapFromRows([
    { slug: 'tc-123-planetarii-1', updatedAt: '2026-09-20T00:00:00.000Z' },
    { slug: 'tc-123-planetarii-1', updatedAt: '2026-09-25T00:00:00.000Z' },
  ]);
  assert.equal(map.get('tc-123-planetarii-1')?.toISOString(), '2026-09-25T00:00:00.000Z');
});

test('sitemap lastmod: a slug missing from the freshness map has no timestamp', () => {
  assert.equal(resolveSitemapLastModified(null), undefined);
});

test('sitemap lastmod: the events builder reads freshness over HTTP', () => {
  const source = fs.readFileSync(path.join(WEB_ROOT, 'src/lib/sitemap-data.ts'), 'utf8');
  assert.match(source, /fetchPublicApiJson<\{ freshness: Record<string, string> \}>/);
  assert.match(source, /freshness\[slug\]/);
  assert.doesNotMatch(source, /@daibilet\/backend\/public-read/);
});

