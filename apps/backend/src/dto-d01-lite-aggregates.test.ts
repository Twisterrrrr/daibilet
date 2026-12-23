/**
 * D01 stage 2 — reuse the Lite aggregate instead of a fourth facet contract.
 *
 * D01 defined its own `toAggregateRow` facet slice. Lite already publishes a
 * facets document (index fields + dictionary) through the CityFirst generation
 * pointer, and its reader answers city-scoped queries. This test builds that
 * generation from the D01 golden rows and compares it with the real R2
 * pipeline, so D01 can point at the Lite aggregate rather than carry one.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPublicCatalogDtoFromSessions } from './public-catalog.dto.js';
import { publishLiteEventsGeneration } from './lite-events-generation.js';
import { buildLiteEventsProjection } from './lite-events-projection.js';
import { readLiteEventsCatalog } from './lite-events-reader.js';
import { LiteEventsGenerationStore } from './lite-events-store.js';
import type { PublicSessionDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = path.join(here, '../../../experiments/dto-d01/fixtures/golden-v3-snapshot.json');
const snapshot = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')) as { sessions: PublicSessionDto[] };
const sessions = snapshot.sessions;

function normalize(payload: unknown): string {
  return JSON.stringify({ ...(payload as Record<string, unknown>), generatedAt: undefined });
}

test('Lite facet aggregate answers the same as the real R2 pipeline on D01 rows', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dto-d01-lite-'));
  const now = Date.now();
  const projection = buildLiteEventsProjection({
    sessions,
    sequence: 1,
    sourceBuiltAt: now,
    builtAt: now,
  });
  publishLiteEventsGeneration(dir, {
    manifest: projection.manifest,
    files: projection.files,
    leaseMs: 5 * 60_000,
    now,
  });

  const store = new LiteEventsGenerationStore({ dir });
  const active = await store.resolveActive();
  assert.equal(active.status, 'ok');
  if (active.status !== 'ok') return;

  const cityKeys = Object.keys(projection.manifest.cities).slice(0, 2);
  assert.ok(cityKeys.length > 0, 'golden rows must produce at least one Lite city document');

  for (const cityKey of cityKeys) {
    const [cityDocument, facets] = await Promise.all([
      store.loadCityDocument(active, cityKey),
      store.loadFacetsDocument(active),
    ]);
    for (const sort of ['time', 'price', 'popular'] as const) {
      const query = { city: cityKey, sort, limit: 24, offset: 0 } as PublicCatalogQuery;
      const lite = readLiteEventsCatalog({
        query,
        cityRows: cityDocument?.rows ?? [],
        facetRows: facets.rows,
        dict: facets.dict,
      });
      const r2 = await buildPublicCatalogDtoFromSessions(sessions, query, { hydrateSlotsFromDb: false });
      assert.equal(normalize(lite), normalize(r2), `Lite aggregate differs from R2 for city=${cityKey} sort=${sort}`);
    }
  }
});
