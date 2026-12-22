/**
 * DAIBILET Lite service: default-off flag, fallback bookkeeping and the
 * "never hide the fallback cost" contract.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { publishLiteEventsGeneration, liteEventsGenerationPath } from './lite-events-generation.js';
import { buildLiteEventsFixtureSessions } from './lite-events-fixture.js';
import { buildLiteEventsProjection } from './lite-events-projection.js';
import { createLiteEventsCatalogService, isLiteEventsEnabled } from './lite-events-service.js';
import { buildPublicCatalogDtoFromSessions } from './public-catalog.dto.js';
import type { PublicCatalogDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';

function query(partial: Partial<PublicCatalogQuery>): PublicCatalogQuery {
  return partial as PublicCatalogQuery;
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-lite-svc-'));
}

const emptyPayload = (): PublicCatalogDto => ({
  generatedAt: 'x',
  items: [],
  total: 0,
  limit: 24,
  offset: 0,
  hasMore: false,
  facets: { cities: [], categories: [], subcategories: [], landings: [], priceSteps: [] },
});

function publishFixture(dir: string, sequence: number, now: number) {
  const sessions = buildLiteEventsFixtureSessions();
  const projection = buildLiteEventsProjection({ sessions, sequence, sourceBuiltAt: now, builtAt: now });
  const published = publishLiteEventsGeneration(dir, { manifest: projection.manifest, files: projection.files, leaseMs: 120_000, now });
  return { sessions, manifest: projection.manifest, ...published };
}

test('Lite flag is off unless explicitly enabled', () => {
  assert.equal(isLiteEventsEnabled({}), false);
  assert.equal(isLiteEventsEnabled({ DAIBILET_LITE_EVENTS: '0' }), false);
  assert.equal(isLiteEventsEnabled({ DAIBILET_LITE_EVENTS: 'true' }), false);
  assert.equal(isLiteEventsEnabled({ DAIBILET_LITE_EVENTS: '1' }), true);
});

test('flag off never touches the generation directory and serves R2', async () => {
  let legacyCalls = 0;
  const service = createLiteEventsCatalogService({
    enabled: () => false,
    dir: path.join(os.tmpdir(), 'daibilet-lite-does-not-exist'),
    legacy: async () => {
      legacyCalls += 1;
      return emptyPayload();
    },
  });
  const payload = await service.buildCatalog(query({ city: 'moskva' }));
  assert.equal(payload.total, 0);
  assert.equal(legacyCalls, 1);
  const metrics = service.getMetrics();
  assert.equal(metrics.flagOff, 1);
  assert.equal(metrics.servedLite, 0);
  assert.equal(metrics.store.pointerChecks, 0, 'flag off must not stat the pointer');
});

test('flag on serves the Lite generation and matches the R2 payload', async () => {
  const dir = tempDir();
  try {
    const { sessions } = publishFixture(dir, 1, Date.now());
    const service = createLiteEventsCatalogService({ enabled: () => true, dir });
    const current = query({ city: 'moskva', category: 'Концерты', sort: 'price', limit: 10 });
    const lite = await service.buildCatalog(current);
    const r2 = await buildPublicCatalogDtoFromSessions(sessions, current);
    assert.equal(
      JSON.stringify({ ...lite, generatedAt: undefined }),
      JSON.stringify({ ...r2, generatedAt: undefined }),
    );
    assert.equal(service.getMetrics().servedLite, 1);
    assert.equal(service.getMetrics().fallbackUnsupportedQuery, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('unsupported queries and broken documents fall back to R2 and are counted', async () => {
  const dir = tempDir();
  try {
    publishFixture(dir, 1, Date.now());
    const warnings: string[] = [];
    let legacyCalls = 0;
    const legacy = async (): Promise<PublicCatalogDto> => {
      legacyCalls += 1;
      return emptyPayload();
    };
    const service = createLiteEventsCatalogService({
      enabled: () => true,
      dir,
      legacy,
      warn: (message) => warnings.push(message),
      warningIntervalMs: 0,
    });

    await service.buildCatalog(query({}));
    await service.buildCatalog(query({ city: 'moskva', q: 'театр' }));
    await service.buildCatalog(query({ city: 'moskva', ids: ['evt-1'] }));
    assert.equal(legacyCalls, 3);
    let metrics = service.getMetrics();
    assert.equal(metrics.fallbackUnsupportedQuery, 3);
    assert.deepEqual(metrics.fallbackUnsupportedReasons, { 'city-required': 1, search: 1, ids: 1 });

    // unknown city is still a Lite answer (empty list, national facets)
    const unknown = await service.buildCatalog(query({ city: 'unknown-city' }));
    assert.equal(unknown.total, 0);
    assert.equal(legacyCalls, 3);

    // broken city document -> fallback + warning
    const second = publishFixture(dir, 2, Date.now());
    const cityEntry = second.manifest.cities.moskva!;
    fs.writeFileSync(path.join(liteEventsGenerationPath(dir, second.ref), cityEntry.file), '{"schema":"broken"}');
    await service.buildCatalog(query({ city: 'moskva' }));
    assert.equal(legacyCalls, 4);
    metrics = service.getMetrics();
    assert.equal(metrics.fallbackError, 1);
    assert.ok(warnings.some((line) => line.includes('lite events fallback to R2')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing generation falls back to R2 with a counted reason', async () => {
  const emptyDir = tempDir();
  try {
    let legacyCalls = 0;
    const service = createLiteEventsCatalogService({
      enabled: () => true,
      dir: emptyDir,
      legacy: async () => {
        legacyCalls += 1;
        return emptyPayload();
      },
      warn: () => undefined,
    });
    await service.buildCatalog(query({ city: 'moskva' }));
    assert.equal(legacyCalls, 1);
    const metrics = service.getMetrics();
    assert.equal(metrics.fallbackNoGeneration, 1);
    assert.deepEqual(metrics.fallbackGenerationReasons, { missing: 1 });
    assert.equal(metrics.lastFallbackReason, 'generation:missing');
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});
