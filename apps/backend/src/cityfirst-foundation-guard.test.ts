import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (file: string) => readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');

test('CityFirst foundation: byId is prepared at adopt regardless of the feature flag', () => {
  const src = read('public-catalog.dto.ts');
  const start = src.indexOf('function adoptCatalogCache');
  assert.ok(start >= 0, 'adoptCatalogCache must exist');
  const adopt = src.slice(start, start + 4000);
  assert.ok(adopt.includes('next.indexes?.destinationIndex'), 'byId must be built when destinationIndex exists');
  assert.equal(
    /process\.env\.DAIBILET_CITY_SCOPE_FIRST/.test(adopt),
    false,
    'adoptCatalogCache must not gate byId on DAIBILET_CITY_SCOPE_FIRST',
  );
});

test('CityFirst foundation: venue scopeProjection is prepared regardless of the feature flag', () => {
  const src = read('public-venue-read.js');
  assert.equal(
    /DAIBILET_CITY_SCOPE_FIRST\s*===\s*'1'\s*&&\s*take\s*===\s*500/.test(src),
    false,
    'scopeProjection must not be gated on DAIBILET_CITY_SCOPE_FIRST',
  );
  assert.ok(/scopeProjection:\s*take\s*===\s*500\s*&&\s*!options\.shell/.test(src));
});

test('CityFirst foundation: prepared venue scope survives the 5-minute fresh TTL until staleUntil', () => {
  const src = read('public-venue-read.js');
  const start = src.indexOf('export function readPreparedCityVenueScope');
  assert.ok(start >= 0, 'readPreparedCityVenueScope must exist');
  const fn = src.slice(start, start + 700);
  assert.ok(fn.includes('entry.staleUntil'), 'prepared scope must be valid until staleUntil');
  assert.equal(
    /Date\.now\(\)\s*>=\s*entry\.expiresAt/.test(fn),
    false,
    'expired 5-minute expiresAt must not drop a ready projection when no newer generation exists',
  );
});

test('CityFirst foundation: scope-first city read path fails closed and never calls the full catalog loader', () => {
  const src = read('public-city.dto.ts');
  const blockStart = src.indexOf('const indexedFirst = process.env.DAIBILET_CITY_SCOPE_FIRST');
  assert.ok(blockStart >= 0, 'scope-first branch must exist');
  const block = src.slice(blockStart, blockStart + 2600);
  assert.ok(block.includes('throw new CitySnapshotUnavailable()'), 'missing projection must fail closed (503)');
  assert.ok(
    /const catalogPromise = indexedFirst\s*\?\s*Promise\.resolve\(\[\] as PublicSessionDto\[\]\)/.test(block),
    'indexedFirst path must not load the full catalog',
  );
});
