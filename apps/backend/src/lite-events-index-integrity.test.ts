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
import { timeBucket } from './public-datetime.js';
import { isPublicCatalogExcludedMuseumAdmission } from './public-catalog-exclusions.js';
import { sessionHasCoverImage } from './public-catalog-grouping.js';
import { buildLiteEventsFixtureSessions } from './lite-events-fixture.js';
import { LiteEventsGenerationError, publishLiteEventsGeneration } from './lite-events-generation.js';
import { createLiteEventsDict, finalizeLiteEventsDict, liteEventIndexFields, validateLiteFilterRows } from './lite-events-index.js';
import { assertLiteRowsMatchSource, buildLiteEventsProjection } from './lite-events-projection.js';
import { readLiteEventsCatalog } from './lite-events-reader.js';
import { createLiteEventsCatalogService } from './lite-events-service.js';
import { LiteEventsGenerationStore } from './lite-events-store.js';
import {
  liteEventsSha256,
  type LiteEventRow,
  type LiteEventsCityRef,
  type LiteEventsDict,
  type LiteEventsManifest,
  type LiteFacetRow,
  type LiteFacetsDocument,
} from './lite-events-types.js';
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

/**
 * Mirrored corruption: the same row is edited in the city document and in the
 * facet index, so the cross-document fingerprint check still passes. The
 * invariant has to come from the row's own facts, not from the second document.
 */
function rewriteMirrored(
  files: Map<string, string>,
  manifest: LiteEventsManifest,
  mutate: (
    cityRow: Record<string, unknown>,
    facetRow: Record<string, unknown>,
    item: Record<string, unknown>,
  ) => boolean,
): void {
  const facetsFile = manifest.facets.file;
  const facetsDoc = JSON.parse(files.get(facetsFile)!) as {
    dict: Record<string, unknown>;
    rows: Array<Record<string, unknown>>;
  };
  const keyOf = (row: Record<string, unknown>): string =>
    JSON.stringify([
      row.destId,
      row.catId,
      row.subIds,
      row.listIds,
      row.landingRawIds,
      row.landingLcIds,
      row.catTokens,
      row.tagTokens,
      row.ageN,
      row.tzId,
      row.filterStartsAt,
      row.slotDays,
      row.slotWeekends,
      row.hasValidCandidate,
      row.evening,
      row.startHour,
      row.openDate,
      row.hpCombo,
      row.destination,
      row.priceFrom ?? null,
    ]);
  const facetsByKey = new Map<string, Record<string, unknown>>();
  for (const row of facetsDoc.rows) {
    const key = keyOf(row);
    if (!facetsByKey.has(key)) facetsByKey.set(key, row);
  }
  const docsByFile = new Map<string, { rows: Array<Record<string, unknown>> }>();
  let mutated = false;
  // The served city document is `moskva` in this suite, so prefer it: a mirrored
  // edit there must be caught when that city is served.
  const orderedKeys = [
    ...('moskva' in manifest.cities ? ['moskva'] : []),
    ...Object.keys(manifest.cities).filter((key) => key !== 'moskva'),
  ];
  for (const cityKey of orderedKeys) {
    if (mutated) break;
    const entry = manifest.cities[cityKey]!;
    let doc = docsByFile.get(entry.file);
    if (!doc) {
      doc = JSON.parse(files.get(entry.file)!) as { rows: Array<Record<string, unknown>> };
      docsByFile.set(entry.file, doc);
    }
    for (const cityRow of doc.rows) {
      const facetRow = facetsByKey.get(keyOf(cityRow));
      if (!facetRow || !cityRow.item || typeof cityRow.item !== 'object') continue;
      if (!mutate(cityRow, facetRow, cityRow.item as Record<string, unknown>)) continue;
      mutated = true;
      break;
    }
  }
  if (!mutated) return;
  // Recompute the sha of every touched city document and of the facet document.
  for (const [file, doc] of docsByFile) {
    const body = JSON.stringify(doc);
    files.set(file, body);
    for (const [otherKey, otherEntry] of Object.entries(manifest.cities)) {
      if (otherEntry.file !== file) continue;
      manifest.cities[otherKey] = {
        ...manifest.cities[otherKey]!,
        sha256: liteEventsSha256(body),
        bytes: Buffer.byteLength(body),
      } as LiteEventsCityRef;
    }
  }
  const facetsBody = JSON.stringify(facetsDoc);
  files.set(facetsFile, facetsBody);
  manifest.facets = {
    ...manifest.facets,
    sha256: liteEventsSha256(facetsBody),
    bytes: Buffer.byteLength(facetsBody),
  };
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
    {
      name: 'mirrored availability flag on a row with slot days',
      expect: /hasValidCandidate false contradicts \d+ slot day/,
      corrupt: (files, manifest) =>
        rewriteMirrored(files, manifest, (cityRow, facetRow) => {
          if (!Array.isArray(cityRow.slotDays) || (cityRow.slotDays as number[]).length === 0) return false;
          if (cityRow.hasValidCandidate !== true) return false;
          cityRow.hasValidCandidate = false;
          facetRow.hasValidCandidate = false;
          return true;
        }),
    },
    {
      name: 'mirrored evening flag on a daytime filter row',
      expect: /evening true contradicts filterStartsAt/,
      corrupt: (files, manifest) =>
        rewriteMirrored(files, manifest, (cityRow, facetRow) => {
          // The witness is the snapshot start instant, not the card: pick a row
          // whose snapshot start is daytime so the flag contradicts it.
          const hour = cityRow.startHour;
          if (typeof hour !== 'number' || hour < 6 || hour >= 17) return false;
          if (cityRow.evening !== false) return false;
          cityRow.evening = true;
          facetRow.evening = true;
          return true;
        }),
    },
    {
      name: 'mirrored start hour moved to daytime on an evening row',
      expect: /startHour 10 contradicts filterStartsAt/,
      corrupt: (files, manifest) =>
        rewriteMirrored(files, manifest, (cityRow, facetRow) => {
          const hour = cityRow.startHour;
          if (typeof hour !== 'number' || hour < 17) return false;
          cityRow.startHour = 10;
          facetRow.startHour = 10;
          return true;
        }),
    },
    {
      name: 'mirrored filterStartsAt moved without its derived fields',
      expect: /contradicts filterStartsAt|contradicts the filter start hour/,
      corrupt: (files, manifest) =>
        rewriteMirrored(files, manifest, (cityRow, facetRow) => {
          const instant = String(cityRow.filterStartsAt ?? '');
          if (!instant) return false;
          const shifted = new Date(new Date(instant).getTime() - 6 * 3600_000).toISOString();
          cityRow.filterStartsAt = shifted;
          facetRow.filterStartsAt = shifted;
          return true;
        }),
    },
    {
      name: 'mirrored filterStartsAt moved to another day',
      expect: /which is not in slotDays/,
      corrupt: (files, manifest) =>
        rewriteMirrored(files, manifest, (cityRow, facetRow) => {
          const instant = String(cityRow.filterStartsAt ?? '');
          if (!instant) return false;
          // Same local hour (so hour and flag stay consistent), a foreign day.
          const shifted = new Date(new Date(instant).getTime() - 40 * 24 * 3600_000).toISOString();
          cityRow.filterStartsAt = shifted;
          facetRow.filterStartsAt = shifted;
          return true;
        }),
    },
    {
      name: 'filterStartsAt patched only in the city row',
      expect: /city row is missing from the generation facet index/,
      corrupt: (files, manifest) =>
        rewriteCityRows(files, manifest, (rows) => {
          // One hour later, same local day and same bucket: the row stays locally
          // consistent, so only the cross-document fingerprint can catch it.
          const row = rows.find(
            (entry) =>
              typeof entry.filterStartsAt === 'string' &&
              entry.filterStartsAt !== '' &&
              typeof entry.startHour === 'number' &&
              entry.startHour >= 6 &&
              entry.startHour < 15,
          );
          if (!row) return;
          row.filterStartsAt = new Date(new Date(String(row.filterStartsAt)).getTime() + 3600_000).toISOString();
          row.startHour = (row.startHour as number) + 1;
        }),
    },
    {
      name: 'mirrored weekend flag on a weekday slot',
      expect: /slotWeekends\[0\] .* contradicts day/,
      corrupt: (files, manifest) =>
        rewriteMirrored(files, manifest, (cityRow, facetRow) => {
          const weekends = cityRow.slotWeekends as number[];
          if (!Array.isArray(weekends) || weekends.length === 0) return false;
          const flipped = weekends[0] === 1 ? 0 : 1;
          weekends[0] = flipped;
          facetRow.slotWeekends = [...weekends];
          return true;
        }),
    },
    {
      name: 'timezone dictionary swapped to another zone',
      expect: /tzId \d+ resolves to "Asia\/Novosibirsk", but the card city resolves to/,
      corrupt: (files, manifest) =>
        rewriteFacets(files, manifest, (doc) => {
          const zones = doc.dict.timeZones as string[];
          zones[0] = 'Asia/Novosibirsk';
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


test('an intact v6 generation still serves Lite after the integrity checks', async () => {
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

test('the producer fails closed when the projection violates the reader invariants', async () => {
  const sessions = buildLiteEventsFixtureSessions();
  // Snapshot `timeBucket` flipped to evening while the snapshot's own start
  // instant is a morning one: the flag contradicts the hour it is derived from.
  const filterSessions = sessions.map((session, index) =>
    index === 0 ? { ...session, timeBucket: 'evening' as const } : session,
  );
  const now = Date.now();
  assert.throws(
    () =>
      buildLiteEventsProjection({
        sessions,
        filterSessions,
        sequence: 1,
        sourceBuiltAt: now,
        builtAt: now,
      }),
    (error: unknown) =>
      error instanceof LiteEventsGenerationError &&
      error.code === 'validation_failed' &&
      /evening true contradicts filterStartsAt/.test(error.message),
  );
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

/** One Moscow session per local hour of a fixed day, plus an unknown instant. */
function hourBoundarySessions(): PublicSessionDto[] {
  const template = buildLiteEventsFixtureSessions().find((session) => session.city === 'Москва')!;
  const sessions: PublicSessionDto[] = [];
  for (let hour = 0; hour < 24; hour += 1) {
    // 2026-12-24 is a Moscow winter day (UTC+3, no DST): local hour h == UTC hour h-3.
    const startsAt = new Date(Date.UTC(2026, 11, 24, hour - 3, 30)).toISOString();
    const bucket = timeBucket(startsAt, 'Europe/Moscow');
    const id = `evt-hour-${String(hour).padStart(2, '0')}`;
    sessions.push({
      ...template,
      id,
      slug: id,
      title: `Час ${hour}`,
      startsAt,
      timeBucket: bucket,
      sessionCount: 1,
      upcomingSlots: [{ ...template.upcomingSlots![0]!, eventId: id, startsAt, timeBucket: bucket }],
    });
  }
  // Unknown instant: the snapshot row carries no start at all. `timeBucket('')`
  // is 'night', so the `evening` preset matches it exactly as R2 would.
  sessions.push({
    ...template,
    id: 'evt-hour-unknown',
    slug: 'evt-hour-unknown',
    title: 'Без времени',
    startsAt: '',
    timeBucket: 'night',
    sessionCount: 1,
    upcomingSlots: [],
  });
  return sessions;
}

test('filterStartsAt hours: every local hour, the midnight edge and an unknown instant', () => {
  const now = Date.now();
  const projection = buildLiteEventsProjection({
    sessions: hourBoundarySessions(),
    sequence: 1,
    sourceBuiltAt: now,
    builtAt: now,
  });
  const facets = JSON.parse(projection.files.get('facets.json')!) as LiteFacetsDocument;
  // The serialized document must satisfy the reader checks as well.
  validateLiteFilterRows(facets.rows, facets.dict, 'facets');
  const rows = facets.rows as unknown as Array<Record<string, unknown>>;
  for (let hour = 0; hour < 24; hour += 1) {
    const id = `evt-hour-${String(hour).padStart(2, '0')}`;
    const row = rows.find((entry) => String(entry.filterStartsAt) !== '' && entry.startHour === hour);
    assert.ok(row, `row for local hour ${hour} exists`);
    assert.equal(row.startHour, hour, `startHour for local hour ${hour}`);
    assert.equal(row.evening, hour >= 17 || hour < 6, `evening flag for local hour ${hour}`);
  }
  // Same check for the two Moscow midnight edges, stated explicitly.
  const boundaries = rows.filter((entry) => typeof entry.startHour === 'number' && entry.startHour >= 0);
  assert.equal(boundaries.find((entry) => entry.startHour === 23)!.evening, true, '23:30 local is night');
  assert.equal(boundaries.find((entry) => entry.startHour === 0)!.evening, true, '00:30 local is night');
  assert.equal(boundaries.find((entry) => entry.startHour === 5)!.evening, true, '05:30 local is night');
  assert.equal(boundaries.find((entry) => entry.startHour === 6)!.evening, false, '06:30 local is morning');
  assert.equal(boundaries.find((entry) => entry.startHour === 16)!.evening, false, '16:30 local is day');
  assert.equal(boundaries.find((entry) => entry.startHour === 17)!.evening, true, '17:30 local is evening');
  assert.equal(boundaries.find((entry) => entry.startHour === 22)!.evening, true, '22:30 local is evening');

  const unknown = rows.find((entry) => entry.filterStartsAt === '');
  assert.ok(unknown, 'the row without a start instant is present');
  assert.equal(unknown.startHour, -1, 'unknown instant has no hour');
  assert.equal(unknown.evening, true, 'unknown instant matches the evening preset like R2 (timeBucket night)');
  assert.equal(unknown.hasValidCandidate, false, 'unknown instant has no valid candidate');
});


test('the producer oracle ties both documents to the source rows', () => {
  const sessions = buildLiteEventsFixtureSessions();
  const now = Date.now();
  const projection = buildLiteEventsProjection({
    sessions,
    sequence: 1,
    sourceBuiltAt: now,
    builtAt: now,
  });
  const facets = JSON.parse(projection.files.get('facets.json')!) as LiteFacetsDocument;
  const facetRows = facets.rows as unknown as LiteFacetRow[];
  const sources = sessions
    .filter((session) => !isPublicCatalogExcludedMuseumAdmission(session) && sessionHasCoverImage(session))
    .map((session) => ({ session, filterSource: session }));
  assert.equal(sources.length, facetRows.length, 'one facet row per projected session');

  const cityById = new Map<string, LiteEventRow>();
  for (const ref of Object.values(projection.manifest.cities)) {
    const document = JSON.parse(projection.files.get(ref.file)!) as { rows: LiteEventRow[] };
    for (const row of document.rows) cityById.set(row.id, row);
  }
  const cityRows = sources.map((entry) => cityById.get(entry.session.id)!);
  const accumulator = createLiteEventsDict();
  for (const entry of sources) liteEventIndexFields(entry.session, entry.filterSource, accumulator);

  assert.doesNotThrow(() => assertLiteRowsMatchSource(cityRows, facetRows, sources, accumulator));

  const flipEvening = <T extends { evening: boolean }>(rows: T[], index: number): T[] =>
    rows.map((row, position) => (position === index ? { ...row, evening: !row.evening } : row));
  assert.throws(
    () => assertLiteRowsMatchSource(flipEvening(cityRows, 0), facetRows, sources, accumulator),
    /the city document drifted/,
  );
  assert.throws(
    () => assertLiteRowsMatchSource(cityRows, flipEvening(facetRows, 0), sources, accumulator),
    /the facet document drifted/,
  );
  assert.throws(
    () => assertLiteRowsMatchSource(flipEvening(cityRows, 0), flipEvening(facetRows, 0), sources, accumulator),
    /both documents drifted/,
  );
  // A card that does not belong to the hydrated row is caught as well.
  const brokenCard = cityRows.map((row, position) =>
    position === 0 ? { ...row, item: { ...row.item, title: `${row.item.title} (patched)` } } : row,
  );
  assert.throws(
    () => assertLiteRowsMatchSource(brokenCard, facetRows, sources, accumulator),
    /the card of row .* does not match its hydrated session/,
  );
  // The whole ticket payload is compared, not just the identity fields: a
  // purchase link or a slot chip the row never carried from its source is drift.
  const patchedTicket = cityRows.map((row, position) =>
    position === 0
      ? {
          ...row,
          item: {
            ...row.item,
            purchaseUrl: `${row.item.purchaseUrl ?? 'https://example.invalid/cta'}?patched=1`,
            upcomingSlots: (row.item.upcomingSlots ?? []).map((slot, slotIndex) =>
              slotIndex === 0 ? { ...slot, startsAt: '2026-12-31T19:00:00.000Z' } : slot,
            ),
          },
        }
      : row,
  );
  assert.throws(
    () => assertLiteRowsMatchSource(patchedTicket, facetRows, sources, accumulator),
    /the card of row .* does not match its hydrated session/,
  );
});


