import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPublicCityPage, buildPublicDestinations, clearPublicDataCaches } from '../src/dto.js';
import { createDb } from '../src/db.js';
import {
  buildPublicCityDto,
  buildPublicDestinationsDto,
  clearPublicCityDtoCache,
} from '../src/public-city.dto.js';
import { clearPublicCatalogDtoCache } from '../src/public-catalog.dto.js';
import { buildSocialPreviewForPath } from '../src/social-preview.js';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(dirname, '../../..');
const db = createDb(projectRoot);

clearPublicDataCaches();
clearPublicCatalogDtoCache();
clearPublicCityDtoCache();

const [legacyDestinations, typedDestinations] = await Promise.all([
  buildPublicDestinations(db),
  buildPublicDestinationsDto(true),
]);
assert.deepEqual(
  typedDestinations.destinations,
  legacyDestinations.destinations,
  'destination catalog',
);
console.log(`${typedDestinations.destinations.length} destinations, parity ok`);

const parityCases = [
  { name: 'Moscow', locator: 'moskva', type: 'city' },
  { name: 'Saint Petersburg', locator: 'sankt-peterburg', type: 'city' },
  { name: 'Moscow Oblast regional hub', locator: 'moskovskaya-oblast', type: 'region' },
];

for (const destination of parityCases) {
  const [legacy, typed] = await Promise.all([
    buildPublicCityPage(db, destination.locator),
    buildPublicCityDto(destination.locator),
  ]);
  assert.ok(legacy, `${destination.name}: legacy page`);
  assert.ok(typed, `${destination.name}: typed page`);
  assert.equal(typed.city.type, destination.type, `${destination.name}: destination type`);
  assert.deepEqual(cityCore(typed.city), cityCore(legacy.city), `${destination.name}: city`);
  assert.deepEqual(typed.sessions.map(sessionCore), legacy.sessions.map(sessionCore), `${destination.name}: sessions`);
  assert.deepEqual(typed.venues.map(venueCore), legacy.venues.map(venueCore), `${destination.name}: venues`);
  assert.deepEqual(typed.landings.map(landingCore), legacy.landings.map(landingCore), `${destination.name}: landings`);
  assert.deepEqual(typed.stats, legacy.stats, `${destination.name}: stats`);
  console.log(`${destination.name}: ${typed.sessions.length} events, ${typed.venues.length} venues, parity ok`);
}

const unknownSlug = '__legacy-api-parity-unknown-city__';
const [legacyUnknown, typedUnknown] = await Promise.all([
  buildPublicCityPage(db, unknownSlug),
  buildPublicCityDto(unknownSlug, true),
]);
assert.equal(legacyUnknown, null, 'unknown city: legacy not-found');
assert.equal(typedUnknown, null, 'unknown city: typed not-found');
console.log('unknown city: legacy and typed not-found parity ok');

const [legacyPreview, typedPreview] = await Promise.all([
  buildSocialPreviewForPath(db, '/cities/moskva', {
    buildPublicCityPage: buildPublicCityPage,
  }),
  buildSocialPreviewForPath(db, '/cities/moskva', {
    buildPublicCityPage: (_db: unknown, slug: string) => buildPublicCityDto(slug),
  }),
]);
assert.ok(legacyPreview, 'legacy Moscow social preview');
assert.ok(typedPreview, 'typed Moscow social preview');
assert.equal(typedPreview.type, legacyPreview.type, 'social preview type');
assert.equal(typedPreview.url, legacyPreview.url, 'social preview canonical URL');
assert.equal(typedPreview.title, legacyPreview.title, 'social preview title');
assert.equal(typedPreview.description, legacyPreview.description, 'social preview description');
console.log('Moscow social preview: title, description, type and canonical URL parity ok');

const refreshDestinations = await buildPublicDestinationsDto(true);
assert.deepEqual(refreshDestinations.destinations, typedDestinations.destinations, 'destination refresh contract');
console.log('destination refresh: contract and semantic output ok');

process.exit(0);

function cityCore(value: any) {
  return {
    id: value.id,
    slug: value.slug,
    sourceSlug: value.sourceSlug,
    name: value.name,
    title: value.title,
    type: value.type,
    isDestination: value.isDestination,
    events: value.events,
    venues: value.venues,
    categories: value.categories,
  };
}

function sessionCore(value: any) {
  return {
    id: value.id,
    slug: value.slug,
    groupEventIds: value.groupEventIds,
    title: value.title,
    destination: value.destination,
    venueId: value.venueId,
    category: value.category,
    startsAt: value.startsAt,
    priceFrom: value.priceFrom,
  };
}

function venueCore(value: any) {
  return {
    id: value.id,
    slug: value.slug,
    name: value.name,
    city: value.city,
    address: value.address,
    type: value.type,
    pageStatus: value.pageStatus,
    shortDescription: value.shortDescription,
    heroImageUrl: value.heroImageUrl,
    events: value.events,
    categories: value.categories,
  };
}

function landingCore(value: any) {
  return {
    slug: value.slug,
    title: value.title,
    subtitle: value.subtitle,
    chips: value.chips,
    events: value.events,
    venues: value.venues,
    priceFrom: value.priceFrom,
    strength: value.strength,
  };
}
