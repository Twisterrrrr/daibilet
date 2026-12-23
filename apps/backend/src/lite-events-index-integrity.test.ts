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
  buildSessions: () => PublicSessionDto[] = buildLiteEventsFixtureSessions,
): { sessions: PublicSessionDto[] } {
  const sessions = buildSessions();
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

interface RewriteContext {
  files: Map<string, string>;
  manifest: LiteEventsManifest;
}

function rewriteCityRows(
  files: Map<string, string>,
  manifest: LiteEventsManifest,
  mutate: (rows: Array<Record<string, unknown>>, context: RewriteContext) => void,
): void {
  // Several city keys can share one document file (city, destination, slugs), so
  // the rows are rewritten once per file and every referencing key gets the same sha.
  const keysByFile = new Map<string, string[]>();
  for (const [key, entry] of Object.entries(manifest.cities)) {
    const keys = keysByFile.get(entry.file) ?? [];
    keys.push(key);
    keysByFile.set(entry.file, keys);
  }
  for (const [file, keys] of keysByFile) {
    const doc = JSON.parse(files.get(file)!) as { rows: Array<Record<string, unknown>> };
    mutate(doc.rows, { files, manifest });
    const body = JSON.stringify(doc);
    files.set(file, body);
    const sha256 = liteEventsSha256(body);
    const bytes = Buffer.byteLength(body);
    for (const key of keys) {
      manifest.cities[key] = { ...manifest.cities[key]!, sha256, bytes } as LiteEventsCityRef;
    }
  }
}


/**
 * Swap the dictionary id of a token a row needs with the id of a token the same
 * row does not carry: the numeric lists stay dense and in range, but the row's
 * tokens now resolve to the wrong values - exactly the "index is shuffled" case.
 */
function swapTokenIdForRow(doc: { dict: Record<string, unknown>; rows: Array<Record<string, unknown>> }): void {
  const tokens = doc.dict.tokens as Record<string, number>;
  const categories = doc.dict.categories as string[];
  const subcategories = doc.dict.subcategories as string[];
  const names = Object.keys(tokens);
  for (const row of doc.rows) {
    const catTokens = row.catTokens as number[];
    const tagTokens = row.tagTokens as number[];
    const labels: string[] = [];
    const catId = row.catId as number;
    if (catId >= 0) labels.push(categories[catId] ?? '');
    for (const id of (row.subIds as number[]).slice(0, 3)) labels.push(subcategories[id] ?? '');
    for (const label of labels) {
      const own = tokens[label];
      if (own === undefined || !catTokens.includes(own)) continue;
      const other = names.find(
        (name) => name !== label && !catTokens.includes(tokens[name]!) && !tagTokens.includes(tokens[name]!),
      );
      if (other === undefined) continue;
      const otherId = tokens[other]!;
      tokens[label] = otherId;
      tokens[other] = own;
      return;
    }
  }
}


test('a corrupt dictionary or row index fails over to R2 instead of hiding cards', async () => {
  const cases: Array<{
    name: string;
    expect: RegExp;
    corrupt: (files: Map<string, string>, manifest: LiteEventsManifest) => void;
    sessions?: () => PublicSessionDto[];
  }> = [
    {
      name: 'truncated destinations array',
      expect: /destId \d+ is outside the dictionary/,
      corrupt: (files, manifest) =>
        rewriteFacets(files, manifest, (doc) => {
          doc.dict.destinations = (doc.dict.destinations as string[]).slice(0, 1);
        }),
    },
    {
      name: 'category token outside the token space',
      expect: /catTokens refers to id 999999/,
      corrupt: (files, manifest) =>
        rewriteFacets(files, manifest, (doc) => {
          doc.rows[0]!.catTokens = [999_999];
        }),
    },
    {
      name: 'city row with subcategory id outside the dictionary',
      expect: /subIds refers to id 999999/,
      corrupt: (files, manifest) =>
        rewriteCityRows(files, manifest, (rows) => {
          rows[0]!.subIds = [999_999];
        }),
    },
    {
      name: 'city row without its list card',
      expect: /has no list card/,
      corrupt: (files, manifest) =>
        rewriteCityRows(files, manifest, (rows) => {
          delete rows[0]!.item;
        }),
    },
    {
      name: 'landing titles no longer aligned with landing slugs',
      expect: /landingTitles must align with landingSlugs/,
      corrupt: (files, manifest) =>
        rewriteFacets(files, manifest, (doc) => {
          doc.dict.landingTitles = (doc.dict.landingTitles as string[]).concat('orphan');
        }),
    },
    {
      name: 'city row with an emptied catTokens list',
      expect: /catTokens (needs|does not contain) the token/,
      corrupt: (files, manifest) =>
        rewriteCityRows(files, manifest, (rows) => {
          const row = rows.find(
            (entry) => Array.isArray(entry.catTokens) && (entry.catTokens as number[]).length > 0,
          );
          if (row) row.catTokens = [];
        }),
    },
    {
      name: 'list card id differs from the row id',
      expect: /list card id "evt-foreign" does not match/,
      corrupt: (files, manifest) =>
        rewriteCityRows(files, manifest, (rows) => {
          const row = rows.find((entry) => entry.item && typeof entry.item === 'object');
          if (row) (row.item as Record<string, unknown>).id = 'evt-foreign';
        }),
    },
    {
      name: 'swapped destinations in the dictionary',
      expect: /destId \d+ (does not resolve|does not match)/,
      corrupt: (files, manifest) =>
        rewriteFacets(files, manifest, (doc) => {
          const names = doc.dict.destinations as string[];
          if (names.length > 1) [names[0], names[1]] = [names[1]!, names[0]!];
        }),
    },
    {
      name: 'token ids swapped in the dictionary',
      expect: /catTokens (needs|does not contain) the token/,
      corrupt: (files, manifest) => rewriteFacets(files, manifest, swapTokenIdForRow),
    },
    {
      name: 'landing lookup map emptied',
      expect: /landingRaw carries 0 keys for 1 landing slugs/,
      corrupt: (files, manifest) =>
        rewriteFacets(files, manifest, (doc) => {
          doc.dict.landingRaw = {};
        }),
    },
    {
      name: 'landing ids swapped in the dictionary',
      expect: /landingRaw\["[^"]+"\] resolves to/,
      sessions: () =>
        buildLiteEventsFixtureSessions().map((session, index) =>
          index % 4 === 0 ? { ...session, landingSlugs: ['novyj-god', 'letnie-kontserty'] } : session,
        ),
      corrupt: (files, manifest) =>
        rewriteFacets(files, manifest, (doc) => {
          const raw = doc.dict.landingRaw as Record<string, number>;
          const keys = Object.keys(raw);
          if (keys.length > 1) {
            const first = raw[keys[0]!]!;
            raw[keys[0]!] = raw[keys[1]!]!;
            raw[keys[1]!] = first;
          }
        }),
    },
    {
      name: 'fractional slot day on a city row',
      expect: /non-integer slot day/,
      corrupt: (files, manifest) =>
        rewriteCityRows(files, manifest, (rows) => {
          const row = rows.find(
            (entry) => Array.isArray(entry.slotDays) && (entry.slotDays as number[]).length > 0,
          );
          if (row) {
            const days = row.slotDays as number[];
            days[0] = days[0]! + 0.5;
          }
        }),
    },
    {
      name: 'category token that no row label resolves to',
      expect: /catTokens carries /,
      corrupt: (files, manifest) =>
        rewriteCityRows(files, manifest, (rows, { files: all, manifest: manifestRef }) => {
          const facets = JSON.parse(all.get(manifestRef.facets.file)!) as {
            dict: {
              tokens: Record<string, number>;
              categories: string[];
              subcategories: string[];
            };
          };
          const { tokens, categories, subcategories } = facets.dict;
          const row = rows.find(
            (entry) =>
              Array.isArray(entry.catTokens) &&
              (entry.catTokens as number[]).length > 0 &&
              entry.item &&
              typeof entry.item === 'object',
          );
          if (!row) return;
          const item = row.item as Record<string, unknown>;
          const labelNames = new Set<string>([
            String(categories[row.catId as number] ?? ''),
            ...(row.subIds as number[]).map((id) => String(subcategories[id] ?? '')),
            String(item.category ?? ''),
            String((item.catalogCategory as { slug?: string } | undefined)?.slug ?? ''),
            String((item.catalogCategory as { title?: string } | undefined)?.title ?? ''),
            String((item.catalogSubcategory as { slug?: string } | undefined)?.slug ?? ''),
            String((item.catalogSubcategory as { title?: string } | undefined)?.title ?? ''),
          ]);
          const own = new Set(row.catTokens as number[]);
          const extra = Object.entries(tokens).find(
            ([name, id]) => !own.has(id) && !labelNames.has(name),
          );
          if (extra) (row.catTokens as number[]).push(extra[1]);
        }),
    },
    {
      name: 'row price differs from the card price',
      expect: /does not match the card price/,
      corrupt: (files, manifest) =>
        rewriteCityRows(files, manifest, (rows) => {
          const row = rows.find((entry) => {
            const card = entry.item as { priceFrom?: unknown } | undefined;
            return typeof entry.priceFrom === 'number' && typeof card?.priceFrom === 'number' && entry.priceFrom !== 1;
          });
          if (row) row.priceFrom = 1;
        }),
    },
  ];
  for (const entry of cases) {
    const dir = tempDir();
    try {
      const { sessions } = publishCorrupted(dir, entry.corrupt, entry.sessions);
      const current = query({ city: 'moskva', limit: 24, offset: 0 });
      let legacyCalls = 0;
      const warnings: string[] = [];
      const service = createLiteEventsCatalogService({
        enabled: () => true,
        dir,
        warn: (message) => warnings.push(message),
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
      assert.ok(
        warnings.some((message) => entry.expect.test(message)),
        `${entry.name}: expected rejection by ${entry.expect}, got ${JSON.stringify(warnings)}`,
      );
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

