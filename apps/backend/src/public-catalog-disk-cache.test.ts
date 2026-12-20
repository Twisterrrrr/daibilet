import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { PublicSessionDto } from './types/public.js';
import {
  loadPublicCatalogDiskCache,
  loadPublicCatalogDiskCacheWithStat,
  resolveCatalogRebuildLockPath,
  resolveCatalogRebuildMode,
  resolvePublicCatalogDiskCachePath,
  writePublicCatalogDiskCache,
} from './public-catalog-disk-cache.js';
import {
  buildPublicCatalogLegacyIndexes,
  hydratePublicCatalogLegacyIndexes,
  serializePublicCatalogLegacyIndexes,
} from './public-catalog-legacy-indexes.js';

test('resolveCatalogRebuildMode defaults to child for Next/web heuristics', () => {
  const prev = {
    mode: process.env.DAIBILET_CATALOG_REBUILD_MODE,
    webPort: process.env.DAIBILET_WEB_PORT,
    nextRuntime: process.env.NEXT_RUNTIME,
  };
  try {
    delete process.env.DAIBILET_CATALOG_REBUILD_MODE;
    delete process.env.DAIBILET_WEB_PORT;
    delete process.env.NEXT_RUNTIME;
    assert.equal(resolveCatalogRebuildMode(), 'inline');

    process.env.DAIBILET_WEB_PORT = '3001';
    assert.equal(resolveCatalogRebuildMode(), 'child');

    delete process.env.DAIBILET_WEB_PORT;
    process.env.NEXT_RUNTIME = 'nodejs';
    assert.equal(resolveCatalogRebuildMode(), 'child');

    process.env.DAIBILET_CATALOG_REBUILD_MODE = 'off';
    assert.equal(resolveCatalogRebuildMode(), 'off');

    process.env.DAIBILET_CATALOG_REBUILD_MODE = 'inline';
    assert.equal(resolveCatalogRebuildMode(), 'inline');
  } finally {
    restoreEnv('DAIBILET_CATALOG_REBUILD_MODE', prev.mode);
    restoreEnv('DAIBILET_WEB_PORT', prev.webPort);
    restoreEnv('NEXT_RUNTIME', prev.nextRuntime);
  }
});

test('typed legacy-index serializer preserves lookup keys and hydrates the canonical row references', () => {
  const session = {
    id: 'event_1', slug: 'moskva-museum', sourceSlug: 'музей-источник', groupEventIds: ['event_twin'],
    cityId: 'city_moscow', city: 'Москва', destination: 'Москва', destinationType: 'city' as const,
    citySlug: 'moskva', sourceCitySlug: 'moscow', venueId: 'venue_1', venueSlug: 'venue-moscow',
    title: 'Museum', category: 'Музеи', landingSlugs: [], priceFrom: 1200, imageUrl: '/images/events/museum.jpg',
  } as unknown as PublicSessionDto;
  const maps = buildPublicCatalogLegacyIndexes([session]);
  assert.deepEqual(maps.destinationIndex.get('city_moscow'), [session]);
  assert.deepEqual(maps.destinationIndex.get('moskva'), [session]);
  assert.deepEqual(maps.venueIndex.get('venue_1'), [session]);
  assert.equal(maps.slugIndex.get('event_twin'), session);
  assert.equal(maps.slugIndex.get('muzey-istochnik'), session);

  const disk = serializePublicCatalogLegacyIndexes([session]);
  const hydrated = hydratePublicCatalogLegacyIndexes([session], disk);
  assert.equal(hydrated?.destinationIndex.get('moskva')?.[0], session);
  assert.equal(hydrated?.venueIndex.get('venue_1')?.[0], session);
  assert.equal(hydrated?.slugIndex.get('event_twin'), session);
  assert.deepEqual(hydrated?.catalogFacets, disk.catalogFacets);
  assert.deepEqual((disk.catalogFacets as { cities: Array<{ name: string; events: number }>; priceSteps: number[] }).cities, [
    { name: 'Москва', events: 1 },
  ]);
  assert.deepEqual((disk.catalogFacets as { cities: Array<{ name: string; events: number }>; priceSteps: number[] }).priceSteps, [500, 1000]);
});

test('resolvePublicCatalogDiskCachePath honors env override', () => {
  const prev = process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE;
  try {
    process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE = '/tmp/daibilet-catalog-test.json';
    assert.equal(resolvePublicCatalogDiskCachePath(), '/tmp/daibilet-catalog-test.json');
  } finally {
    restoreEnv('DAIBILET_PUBLIC_CATALOG_DISK_CACHE', prev);
  }
});

test('catalog rebuild lock follows the snapshot path and honors explicit override', () => {
  const previousSnapshot = process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE;
  const previousLock = process.env.DAIBILET_CATALOG_REBUILD_LOCK;
  try {
    process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE = '/tmp/production/public-catalog-dto.json';
    delete process.env.DAIBILET_CATALOG_REBUILD_LOCK;
    assert.equal(resolveCatalogRebuildLockPath(), '/tmp/production/public-catalog-dto.json.lock');

    process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE = '/tmp/staging/public-catalog-dto.json';
    assert.equal(resolveCatalogRebuildLockPath(), '/tmp/staging/public-catalog-dto.json.lock');

    process.env.DAIBILET_CATALOG_REBUILD_LOCK = '/run/daibilet/catalog.lock';
    assert.equal(resolveCatalogRebuildLockPath(), '/run/daibilet/catalog.lock');
  } finally {
    restoreEnv('DAIBILET_PUBLIC_CATALOG_DISK_CACHE', previousSnapshot);
    restoreEnv('DAIBILET_CATALOG_REBUILD_LOCK', previousLock);
  }
});

test('catalog snapshot path resolves from repo cwd when Next bundles the module', () => {
  const previous = process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE;
  const cwd = process.cwd();
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  try {
    delete process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE;
    process.chdir(path.join(root, 'apps', 'web'));
    assert.equal(
      resolvePublicCatalogDiskCachePath('file:///home/runner/work/daibilet/apps/web/.next/server/chunks/8833.js'),
      path.join(root, 'var', 'cache', 'public-catalog-dto.json'),
    );
  } finally {
    process.chdir(cwd);
    if (previous === undefined) delete process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE;
    else process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE = previous;
  }
});

test('writePublicCatalogDiskCache replaces the snapshot on success and preserves it on failed publication', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-catalog-disk-'));
  const filePath = path.join(dir, 'public-catalog-dto.json');
  const prevEnv = process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE;
  try {
    process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE = filePath;
    const now = Date.now();
    assert.equal(
      writePublicCatalogDiskCache({
        version: 1,
        builtAt: now,
        expiresAt: now + 60_000,
        staleUntil: now + 120_000,
        sessions: [{ id: 'a' } as never],
      }),
      true,
    );
    const firstSnapshot = loadPublicCatalogDiskCache();
    const firstSnapshotBytes = fs.readFileSync(filePath);
    assert.equal(firstSnapshot?.sessions?.[0]?.id, 'a');

    assert.equal(
      writePublicCatalogDiskCache({
        version: 1,
        builtAt: now + 1,
        expiresAt: now + 60_001,
        staleUntil: now + 120_001,
        sessions: [{ id: 'b' } as never],
      }),
      true,
    );
    const publishedBytes = fs.readFileSync(filePath);
    assert.notDeepEqual(publishedBytes, firstSnapshotBytes);
    assert.equal(loadPublicCatalogDiskCache()?.sessions?.[0]?.id, 'b');

    assert.equal(
      writePublicCatalogDiskCache({
        version: 1,
        builtAt: now + 2,
        expiresAt: now + 60_000,
        staleUntil: now + 120_000,
        sessions: [],
      }),
      false,
    );
    assert.deepEqual(fs.readFileSync(filePath), publishedBytes);
    const loaded = loadPublicCatalogDiskCache();
    assert.equal(loaded?.sessions?.length, 1);
    assert.equal(loaded?.sessions?.[0]?.id, 'b');
  } finally {
    restoreEnv('DAIBILET_PUBLIC_CATALOG_DISK_CACHE', prevEnv);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writePublicCatalogDiskCache serializes sessions only as part of the snapshot payload', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-catalog-serialize-'));
  const filePath = path.join(dir, 'public-catalog-dto.json');
  const previousPath = process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE;
  const originalStringify = JSON.stringify;
  const sessions = [{ id: 'serialize-once' } as never];
  let standaloneSessionsPasses = 0;
  let payloadPasses = 0;
  try {
    process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE = filePath;
    JSON.stringify = ((value: unknown, replacer?: unknown, space?: unknown) => {
      if (value === sessions) standaloneSessionsPasses += 1;
      if (value && typeof value === 'object' && (value as { sessions?: unknown }).sessions === sessions) {
        payloadPasses += 1;
      }
      return originalStringify.call(JSON, value, replacer as never, space as never);
    }) as typeof JSON.stringify;

    const now = Date.now();
    assert.equal(writePublicCatalogDiskCache({
      version: 3,
      builtAt: now,
      expiresAt: now + 60_000,
      staleUntil: now + 120_000,
      sessions,
      sessionsBytes: 123,
    }), true);
    assert.equal(standaloneSessionsPasses, 0);
    assert.equal(payloadPasses, 1);
    assert.equal(loadPublicCatalogDiskCache()?.sessions[0]?.id, 'serialize-once');
    assert.equal(loadPublicCatalogDiskCache()?.sessionsBytes, undefined);
  } finally {
    JSON.stringify = originalStringify;
    restoreEnv('DAIBILET_PUBLIC_CATALOG_DISK_CACHE', previousPath);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadPublicCatalogDiskCacheWithStat skips parse when mtime unchanged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-catalog-stat-'));
  const filePath = path.join(dir, 'public-catalog-dto.json');
  const prevEnv = process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE;
  const prevParse = JSON.parse;
  let parseCount = 0;
  try {
    process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE = filePath;
    const now = Date.now();
    assert.equal(
      writePublicCatalogDiskCache({
        version: 2,
        builtAt: now,
        expiresAt: now + 60_000,
        staleUntil: now + 120_000,
        sessions: [{ id: 'a' } as never],
        indexes: {
          destinationIndex: {},
          venueIndex: {},
          slugIndex: {},
          catalogFacets: null,
        },
      }),
      true,
    );

    JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
      parseCount += 1;
      return prevParse(...args);
    }) as typeof JSON.parse;

    const first = await loadPublicCatalogDiskCacheWithStat(null);
    assert.equal(first.status, 'loaded');
    if (first.status !== 'loaded') throw new Error('expected loaded');
    assert.equal(first.snapshot.version, 2);
    assert.equal(first.snapshot.sessions.length, 1);
    const parsesAfterCold = parseCount;
    assert.ok(parsesAfterCold >= 1);

    const second = await loadPublicCatalogDiskCacheWithStat(first.mtimeMs);
    assert.equal(second.status, 'unchanged');
    assert.equal(parseCount, parsesAfterCold, 'unchanged mtime must not JSON.parse again');
  } finally {
    JSON.parse = prevParse;
    restoreEnv('DAIBILET_PUBLIC_CATALOG_DISK_CACHE', prevEnv);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

test('timed load measures read/parse and preserves revision; unchanged and default reads stay uninstrumented', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-catalog-metrics-'));
  const filePath = path.join(dir, 'snapshot.json');
  const old = process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE;
  const version = 3;
  const builtAt = Date.now();
  try {
    process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE = filePath;
    fs.writeFileSync(filePath, JSON.stringify({ version, builtAt, sessions: [{ id: 'private content' }] }));
    const timed = await loadPublicCatalogDiskCacheWithStat(null, true);
    assert.equal(timed.status, 'loaded');
    assert.equal(timed.snapshot.builtAt, builtAt);
    assert.ok(timed.timings && timed.timings.before.rss > 0 && timed.timings.before.heapUsed > 0);
    assert.ok(timed.timings.readMs >= 0 && timed.timings.parseMs >= 0);
    assert.doesNotMatch(JSON.stringify(timed.timings), /private content|snapshot\.json/);
    assert.deepEqual(await loadPublicCatalogDiskCacheWithStat(timed.mtimeMs, true), { status: 'unchanged', mtimeMs: timed.mtimeMs });
    const untimed = await loadPublicCatalogDiskCacheWithStat(null);
    assert.equal(untimed.status, 'loaded');
    assert.equal(untimed.timings, undefined);
  } finally {
    restoreEnv('DAIBILET_PUBLIC_CATALOG_DISK_CACHE', old);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
