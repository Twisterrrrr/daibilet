/**
 * DAIBILET Lite parity: on one unchanged snapshot and one clock, the Lite
 * reader must return the same payload as the R2 catalog path for every query
 * of the supported surface (cities, categories, date presets, sorts, paging,
 * price/age/tag/landing filters, empty results) including physical slot ids
 * and TC/TEP purchase fields.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildPublicCatalogDtoFromSessions } from './public-catalog.dto.js';
import { buildLiteEventsFixtureSessions } from './lite-events-fixture.js';
import { publishLiteEventsGeneration } from './lite-events-generation.js';
import { buildLiteEventsProjection } from './lite-events-projection.js';
import { classifyLiteEventsQuery, readLiteEventsCatalog } from './lite-events-reader.js';
import { LiteEventsGenerationStore } from './lite-events-store.js';
import type { PublicCatalogDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';

function normalized(payload: PublicCatalogDto): string {
  return JSON.stringify({ ...payload, generatedAt: undefined });
}

async function publishFixture(sessions: ReturnType<typeof buildLiteEventsFixtureSessions>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-lite-parity-'));
  const now = Date.now();
  const projection = buildLiteEventsProjection({ sessions, sequence: 1, sourceBuiltAt: now, builtAt: now });
  publishLiteEventsGeneration(dir, {
    manifest: projection.manifest,
    files: projection.files,
    leaseMs: 5 * 60_000,
    now,
  });
  const store = new LiteEventsGenerationStore({ dir });
  return { dir, store };
}

async function readLite(store: LiteEventsGenerationStore, query: PublicCatalogQuery): Promise<PublicCatalogDto> {
  const active = await store.resolveActive();
  assert.equal(active.status, 'ok', 'fixture generation must be active');
  if (active.status !== 'ok') throw new Error('unreachable');
  const [cityDocument, facets] = await Promise.all([
    store.loadCityDocument(active, String(query.city)),
    store.loadFacetsDocument(active),
  ]);
  return readLiteEventsCatalog({ query, cityRows: cityDocument?.rows ?? [], facetRows: facets.rows, dict: facets.dict });
}

function query(partial: Partial<PublicCatalogQuery>): PublicCatalogQuery {
  return partial as PublicCatalogQuery;
}

test('Lite city queries are byte-identical to the R2 catalog pipeline', async () => {
  const sessions = buildLiteEventsFixtureSessions();
  const { dir, store } = await publishFixture(sessions);
  try {
    const cases: PublicCatalogQuery[] = [];
    const cities = ['moskva', 'Москва', 'sankt-peterburg', 'kazan', 'unknown-city'];
    const categories = [undefined, 'all', 'Концерты', 'Театр', 'Экскурсии', 'Рок'];
    const dates = [undefined, 'all', 'today', 'tomorrow', 'weekend', 'evening'];
    for (const city of cities) {
      for (const category of categories) {
        for (const date of dates) {
          for (const sort of ['time', 'price', 'popular'] as const) {
            cases.push(query({
              city,
              ...(category ? { category } : {}),
              ...(date ? { date } : {}),
              sort,
              limit: 24,
              offset: 0,
            }));
          }
        }
      }
    }
    for (const sort of ['time', 'price', 'price_asc', 'price_desc', 'popular', 'departing_soon', 'random'] as const) {
      for (const offset of [0, 1, 2, 4, 50]) {
        cases.push(query({ city: 'moskva', sort, limit: 2, offset }));
      }
    }
    cases.push(
      query({ city: 'moskva', minPrice: 0, maxPrice: 0 }),
      query({ city: 'moskva', minPrice: 500 }),
      query({ city: 'moskva', maxPrice: 1000 }),
      query({ city: 'moskva', priceMax: 1500 }),
      query({ city: 'moskva', ageMax: 6 }),
      query({ city: 'moskva', tag: 'семейное' }),
      query({ city: 'moskva', landing: 'novyj-god' }),
      query({ city: 'moskva', excludeLanding: ['novyj-god'] }),
      query({ city: 'moskva', destination: 'Москва' }),
      query({ city: 'moskva', destination: 'Казань' }),
      query({ city: 'moskva', page: 2, limit: 5 }),
      query({ city: 'moskva', category: 'Нет такой категории' }),
      query({ city: 'moskva', date: 'today', category: 'Экскурсии', sort: 'popular' }),
    );

    let compared = 0;
    let cards = 0;
    let slots = 0;
    for (const current of cases) {
      const support = classifyLiteEventsQuery(current);
      assert.equal(support.supported, true, `expected supported: ${JSON.stringify(current)}`);
      const expected = await buildPublicCatalogDtoFromSessions(sessions, current);
      const actual = await readLite(store, current);
      compared += 1;
      cards += actual.items.length;
      for (const item of actual.items) slots += item.upcomingSlots?.length ?? 0;
      assert.equal(normalized(actual), normalized(expected), `payload mismatch for ${JSON.stringify(current)}`);
    }
    assert.ok(compared >= 400, `expected a broad matrix, got ${compared}`);
    assert.ok(cards > 0, 'matrix must return cards');
    assert.ok(slots > 0, 'matrix must return physical slots');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Lite keeps physical slot ids and TC/TEP purchase fields', async () => {
  const sessions = buildLiteEventsFixtureSessions();
  const { dir, store } = await publishFixture(sessions);
  try {
    const payload = await readLite(store, query({ city: 'moskva', limit: 50 }));
    assert.ok(payload.items.length > 4);
    for (const item of payload.items) {
      if (item.kind === 'OPEN_DATE') continue;
      assert.ok(Array.isArray(item.upcomingSlots) && item.upcomingSlots.length > 0, item.id);
      for (const slot of item.upcomingSlots!) assert.match(String(slot.id), /^evt-.+-slot-\d+$/);
    }
    const providers = new Set(payload.items.map((item) => item.purchaseProvider));
    assert.ok(providers.has('TICKETSCLOUD'), 'TC rows must keep their provider');
    assert.ok(providers.has('TEPLOHOD'), 'TEP rows must keep their provider');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Lite surface is frozen: national, ids, search, date range and refresh stay on R2', () => {
  const unsupported: Array<[string, Partial<PublicCatalogQuery>]> = [
    ['city-required', {}],
    ['city-required', { city: 'all' }],
    ['ids', { city: 'moskva', ids: ['evt-1'] }],
    ['search', { city: 'moskva', q: 'театр' }],
    ['date-range', { city: 'moskva', from: '2026-12-01' }],
    ['date-range', { city: 'moskva', to: '2026-12-31' }],
    ['refresh', { city: 'moskva', refresh: 1 }],
  ];
  for (const [reason, partial] of unsupported) {
    assert.deepEqual(classifyLiteEventsQuery(query(partial)), { supported: false, reason });
  }
  assert.deepEqual(classifyLiteEventsQuery(query({ city: 'moskva' })), { supported: true, city: 'moskva' });
  assert.deepEqual(classifyLiteEventsQuery(query({ city: ' moscow ' })), { supported: true, city: 'moscow' });
});
