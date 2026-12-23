/**
 * DAIBILET Lite generation v4: facet ordering and index integrity.
 *
 * - R2 orders equal-count facet values with `localeCompare('ru')` over the values
 *   in first-appearance order; `localeCompare` reports 0 for Unicode-equivalent
 *   strings (composed `й` vs `и` + combining breve), so the Lite facet order must
 *   reproduce the same stable sort instead of a precomputed rank.
 * - A corrupt dictionary or a row id outside the id space must fail over to R2
 *   (`document_corrupt`), never silently hide cards or return an empty facet.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildPublicCatalogDtoFromSessions } from './public-catalog.dto.js';
import { buildLiteEventsFixtureSessions } from './lite-events-fixture.js';
import { LiteEventsGenerationError, publishLiteEventsGeneration } from './lite-events-generation.js';
import { buildLiteEventsProjection } from './lite-events-projection.js';
import { readLiteEventsCatalog } from './lite-events-reader.js';
import { createLiteEventsCatalogService } from './lite-events-service.js';
import { LiteEventsGenerationStore } from './lite-events-store.js';
import { liteEventsSha256, type LiteEventsCityRef, type LiteEventsManifest } from './lite-events-types.js';
import type { PublicCatalogDto, PublicSessionDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';

const COMPOSED_IY = '\u0439'; // й
const DECOMPOSED_IY = '\u0438\u0306'; // и + combining breve

function query(partial: Partial<PublicCatalogQuery>): PublicCatalogQuery {
  return partial as PublicCatalogQuery;
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-lite-index-'));
}

function normalized(payload: PublicCatalogDto): string {
  return JSON.stringify({ ...payload, generatedAt: undefined });
}

/** Three rows: the national first appearance of `й` is a Kazan row, while Moscow sees `й` first. */
function unicodeSessions(): PublicSessionDto[] {
  const template = buildLiteEventsFixtureSessions().filter((session) => session.city === 'Москва');
  const base = template[0]!;
  const withCategory = (id: string, city: string, label: string): PublicSessionDto => ({
    ...base,
    id,
    slug: id,
    title: `${id} ${label}`,
    city,
    destination: city,
    citySlug: city === 'Москва' ? 'moskva' : 'kazan',
    sourceCitySlug: city === 'Москва' ? 'moscow' : 'kazan',
    groupKey: `merge-${id}|${city}`,
    catalogSubcategory: { slug: `cat-${id}`, title: label },
    catalogCategory: { slug: 'cat-events', title: 'Афиша' },
    subcategories: [],
    tags: [],
  });
  return [
    withCategory('evt-uni-kazan', 'Казань', COMPOSED_IY),
    withCategory('evt-uni-moscow-1', 'Москва', DECOMPOSED_IY),
    withCategory('evt-uni-moscow-2', 'Москва', COMPOSED_IY),
  ];
}

function withUniqueCovers(sessions: PublicSessionDto[]): PublicSessionDto[] {
  return sessions.map((session, index) => ({
    ...session,
    imageUrl: `https://example.invalid/images/unique-${index}.jpg`,
  }));
}

async function publishSessions(dir: string, sessions: PublicSessionDto[]) {
  const now = Date.now();
  const projection = buildLiteEventsProjection({ sessions, sequence: 1, builtAt: now, sourceBuiltAt: now });
  publishLiteEventsGeneration(dir, {
    manifest: projection.manifest,
    files: projection.files,
    leaseMs: 300_000,
    now,
  });
  return { projection, now };
}

test('Unicode-equivalent facet names with equal counts keep the R2 order', async () => {
  const dir = tempDir();
  try {
    const sessions = withUniqueCovers(unicodeSessions());
    await publishSessions(dir, sessions);
    const store = new LiteEventsGenerationStore({ dir });
    const active = await store.resolveActive();
    assert.equal(active.status, 'ok');
    if (active.status !== 'ok') throw new Error('unreachable');
    const current = query({ city: 'moskva', limit: 24, offset: 0 });
    const [cityDoc, facets] = await Promise.all([
      store.loadCityDocument(active, 'moskva'),
      store.loadFacetsDocument(active),
    ]);
    const lite = readLiteEventsCatalog({
      query: current,
      cityRows: cityDoc?.rows ?? [],
      facetRows: facets.rows,
      dict: facets.dict,
    });
    const r2 = await buildPublicCatalogDtoFromSessions(sessions, current, { hydrateSlotsFromDb: false });
    const liteCategories = (lite.facets as { categories: Array<{ name: string; events: number }> }).categories;
    const r2Categories = (r2.facets as { categories: Array<{ name: string; events: number }> }).categories;
    assert.deepEqual(
      liteCategories.map((entry) => entry.name),
      r2Categories.map((entry) => entry.name),
      'facet order must match R2 for localeCompare-equal names',
    );
    assert.equal(r2Categories[0]?.name, DECOMPOSED_IY, 'Moscow sees the decomposed name first');
    assert.equal(normalized(lite), normalized(r2), 'full payload must stay byte-identical');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Publish a generation whose documents are sha-consistent but internally inconsistent. */
function publishCorrupted(
  dir: string,
  corrupt: (files: Map<string, string>, manifest: LiteEventsManifest) => void,
): { sessions: PublicSessionDto[] } {
  const sessions = buildLiteEventsFixtureSessions();
  const now = Date.now();
  const projection = buildLiteEventsProjection({ sessions, sequence: 1, builtAt: now, sourceBuiltAt: now });
  const files = new Map(projection.files);
  const manifest = structuredClone(projection.manifest) as LiteEventsManifest;
  corrupt(files, manifest);
  publishLiteEventsGeneration(dir, { manifest, files, leaseMs: 300_000, now });
  return { sessions };
}

function rewriteFacets(
  files: Map<string, string>,
  manifest: LiteEventsManifest,
  mutate: (doc: { dict: Record<string, unknown>; rows: Array<Record<string, unknown>> }) => void,
): void {
  const file = manifest.facets.file;
  const doc = JSON.parse(files.get(file)!) as { dict: Record<string, unknown>; rows: Array<Record<string, unknown>> };
  mutate(doc);
  const body = JSON.stringify(doc);
  files.set(file, body);
  manifest.facets = { ...manifest.facets, sha256: liteEventsSha256(body), bytes: Buffer.byteLength(body) };
}

function rewriteCityRows(
  files: Map<string, string>,
  manifest: LiteEventsManifest,
  mutate: (rows: Array<Record<string, unknown>>) => void,
): void {
  for (const [key, entry] of Object.entries(manifest.cities)) {
    const file = entry.file;
    const doc = JSON.parse(files.get(file)!) as { rows: Array<Record<string, unknown>> };
    mutate(doc.rows);
    const body = JSON.stringify(doc);
    files.set(file, body);
    const updated: LiteEventsCityRef = { ...entry, sha256: liteEventsSha256(body), bytes: Buffer.byteLength(body) };
    manifest.cities[key] = updated;
  }
}


test('a corrupt dictionary or row index fails over to R2 instead of hiding cards', async () => {
  const cases: Array<{
    name: string;
    corrupt: (files: Map<string, string>, manifest: LiteEventsManifest) => void;
  }> = [
    {
      name: 'truncated destinations array',
      corrupt: (files, manifest) =>
        rewriteFacets(files, manifest, (doc) => {
          doc.dict.destinations = (doc.dict.destinations as string[]).slice(0, 1);
        }),
    },
    {
      name: 'category token outside the token space',
      corrupt: (files, manifest) =>
        rewriteFacets(files, manifest, (doc) => {
          doc.rows[0]!.catTokens = [999_999];
        }),
    },
    {
      name: 'city row with subcategory id outside the dictionary',
      corrupt: (files, manifest) =>
        rewriteCityRows(files, manifest, (rows) => {
          rows[0]!.subIds = [999_999];
        }),
    },
    {
      name: 'city row without its list card',
      corrupt: (files, manifest) =>
        rewriteCityRows(files, manifest, (rows) => {
          delete rows[0]!.item;
        }),
    },
    {
      name: 'landing titles no longer aligned with landing slugs',
      corrupt: (files, manifest) =>
        rewriteFacets(files, manifest, (doc) => {
          doc.dict.landingTitles = (doc.dict.landingTitles as string[]).concat('orphan');
        }),
    },
  ];
  for (const entry of cases) {
    const dir = tempDir();
    try {
      const { sessions } = publishCorrupted(dir, entry.corrupt);
      const current = query({ city: 'moskva', limit: 24, offset: 0 });
      let legacyCalls = 0;
      const service = createLiteEventsCatalogService({
        enabled: () => true,
        dir,
        warn: () => undefined,
        legacy: async (q) => {
          legacyCalls += 1;
          return buildPublicCatalogDtoFromSessions(sessions, q, { hydrateSlotsFromDb: false });
        },
      });
      const payload = await service.buildCatalog(current);
      const metrics = service.getMetrics();
      assert.equal(legacyCalls, 1, `${entry.name}: must fall back to R2`);
      assert.equal(metrics.servedLite, 0, `${entry.name}: must not serve Lite`);
      assert.equal(metrics.fallbackError, 1, `${entry.name}: fallback must be counted`);
      assert.equal(
        normalized(payload),
        normalized(await buildPublicCatalogDtoFromSessions(sessions, current, { hydrateSlotsFromDb: false })),
        `${entry.name}: R2 payload must be returned unchanged`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});


test('an intact v4 generation still serves Lite after the integrity checks', async () => {
  const dir = tempDir();
  try {
    const sessions = buildLiteEventsFixtureSessions();
    await publishSessions(dir, sessions);
    const current = query({ city: 'moskva', limit: 24, offset: 0 });
    let legacyCalls = 0;
    const service = createLiteEventsCatalogService({
      enabled: () => true,
      dir,
      warn: () => undefined,
      legacy: async (q) => {
        legacyCalls += 1;
        return buildPublicCatalogDtoFromSessions(sessions, q, { hydrateSlotsFromDb: false });
      },
    });
    const payload = await service.buildCatalog(current);
    assert.equal(legacyCalls, 0);
    assert.equal(service.getMetrics().servedLite, 1);
    assert.equal(
      normalized(payload),
      normalized(await buildPublicCatalogDtoFromSessions(sessions, current, { hydrateSlotsFromDb: false })),
    );
    // The second request reuses the already validated documents.
    await service.buildCatalog(current);
    assert.equal(service.getMetrics().servedLite, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the reader rejects an out-of-range index directly with document_corrupt', async () => {
  const dir = tempDir();
  try {
    const sessions = buildLiteEventsFixtureSessions();
    await publishSessions(dir, sessions);
    const store = new LiteEventsGenerationStore({ dir });
    const active = await store.resolveActive();
    assert.equal(active.status, 'ok');
    if (active.status !== 'ok') throw new Error('unreachable');
    const current = query({ city: 'moskva', limit: 24, offset: 0 });
    const [cityDoc, facets] = await Promise.all([
      store.loadCityDocument(active, 'moskva'),
      store.loadFacetsDocument(active),
    ]);
    const brokenDict = { ...facets.dict, destinations: facets.dict.destinations.slice(0, 1) };
    assert.throws(
      () =>
        readLiteEventsCatalog({
          query: current,
          cityRows: cityDoc!.rows,
          facetRows: facets.rows,
          dict: brokenDict,
        }),
      (error: unknown) =>
        error instanceof LiteEventsGenerationError &&
        error.code === 'document_corrupt' &&
        /destId|dictionary/.test(error.message),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

