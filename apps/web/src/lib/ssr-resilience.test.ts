import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const WEB_ROOT = join(import.meta.dirname, '..', '..');
const read = (relativePath: string) => readFileSync(join(WEB_ROOT, relativePath), 'utf8');

test('city page distinguishes unavailable API from a real missing city and shares the lookup', () => {
  const page = read('app/places/c/[city]/page.tsx');
  const destinations = read('src/server/cached-public-surfaces.ts');
  const resolver = read('src/server/places-city-resolver.ts');
  const layout = read('src/components/SiteLayout.tsx');

  assert.match(page, /export const revalidate\s*=\s*300/);
  assert.match(page, /const resolveCity = cache\(/);
  assert.match(page, /result\.kind === 'missing'\) notFound\(\)/);
  assert.match(page, /result\.kind === 'unavailable'[\s\S]*?throw new SsrDataUnavailableError/);
  assert.match(page, /initialDestinations=\{destinations\}/);
  assert.match(page, /const resolveCity = cache\(async \(raw: string\) => \{\s*const ssrTrace = createSsrApiTrace\('places-city'\)/);
  assert.doesNotMatch(page, /noStore\(|unstable_noStore\(|CityUnavailablePage/);
  assert.match(destinations, /const getCachedDestinationsForRender = cache\(/);
  assert.match(destinations, /'public-destinations-v6-validated'/);
  assert.match(destinations, /revalidate: 86_400/);
  assert.match(destinations, /destinationsReadFlight.run/);
  assert.match(destinations, /parse: parsePublicDestinations/);
  assert.match(destinations, /parse: parsePublicVenues/);
  assert.match(resolver, /catch \(cause\)[\s\S]*?kind: 'unavailable'/);
  assert.match(resolver, /kind: 'found', city, destinations: payload\.destinations/);
  assert.match(layout, /if \(!initialDestinations\)[\s\S]*?getCachedDestinations\(apiTrace\)/);
});

test('venue metadata and page share the cached DTO request and preserve true 404s', () => {
  const pages = read('src/components/VenuePages.tsx');
  const venueCache = read('src/server/cached-venue-data.ts');

  assert.match(pages, /const loadVenueDto = cache\(async \(slug: string\)/);
  assert.match(pages, /const ssrTrace = createSsrApiTrace\('venue-detail'\)/);
  assert.match(pages, /loadVenueDto\(decoded\)/);
  assert.match(pages, /loadVenueDto\(decodedSlug\)/);
  assert.match(pages, /throw new SsrDataUnavailableError\('venue-detail'/);
  assert.match(pages, /if \(loaded\.kind === 'miss'\) safeNotFound\(\)/);
  assert.match(venueCache, /'public-venue-dto-v10-validated'/);
  assert.match(venueCache, /venueReadFlight.run/);
  assert.match(venueCache, /parse: parsePublicVenue/);
  assert.doesNotMatch(venueCache, /setTimeout/);
  assert.match(venueCache, /timeoutMs: 12_000,[\s\S]*?retries: 1,[\s\S]*?notFoundAsNull: true/);
  assert.match(venueCache, /throw new VenueDtoMissError\(key\)/);
  assert.match(venueCache, /throw error instanceof Error \? error : new Error\(msg\)/);
});

test('SSR API diagnostics carry a bounded correlation ID without query or body logging', () => {
  const client = read('src/server/public-api-client.ts');

  assert.match(client, /'X-Request-ID': options\.ssrTrace\.requestId/);
  assert.match(client, /durationMs:/);
  assert.match(client, /httpStatus,/);
  assert.match(client, /retryScheduled,/);
  assert.match(client, /cacheOutcome: 'next_data_loader_invoked'/);
  assert.match(client, /apiPath\.split\('\?'\)\[0\]/);
  assert.match(client, /attempt < retries/);
  assert.doesNotMatch(client, /JSON\.stringify\(payload\)/);
});


test('only the non-indexable Perm preview may use its fallback during an offline build', () => {
  const preview = read('app/perm2/page.tsx');
  const city = read('app/cities/[slug]/page.tsx');
  const loader = read('src/server/cached-city-data.ts');

  assert.match(preview, /robots:\s*\{ index: false, follow: false \}/);
  assert.match(preview, /loadCityDto\('perm', \{ optionalDuringBuild: true \}\)/);
  assert.match(preview, /if \(loaded\.kind !== 'ok' \|\| !guide\)/);
  assert.match(city, /loadCityDto\(decodedSlug\)/);
  assert.doesNotMatch(city, /optionalDuringBuild/);
  assert.match(loader, /if \(isProductionBuildPhase\(\) && !options\.optionalDuringBuild\) throw error/);
  assert.match(loader, /parse: parsePublicCity/);
});
