/**
 * DAIBILET Lite parity under slot hydration.
 *
 * The R2 request path (`buildPublicCatalogDto`) filters the snapshot rows first
 * (date presets and every other predicate read `startsAt`/`upcomingSlots`/
 * `timeBucket` as they are in the snapshot) and only then hydrates the card slot
 * preview from Prisma. The Lite producer hydrates the whole snapshot instead, so
 * the compact row must keep the *filter* inputs of the snapshot separately from
 * the *card/ranking* inputs of the hydrated row. Otherwise date presets count
 * slots R2 never looked at.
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
import { readLiteEventsCatalog } from './lite-events-reader.js';
import { LiteEventsGenerationStore } from './lite-events-store.js';
import { emulateCatalogSlotHydration, emulateCatalogSlotHydrationWithMovedPrimary } from './lite-events-audit-support.js';
import type { PublicCatalogDto, PublicSessionDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';

function normalized(payload: PublicCatalogDto): string {
  return JSON.stringify({ ...payload, generatedAt: undefined });
}

function query(partial: Partial<PublicCatalogQuery>): PublicCatalogQuery {
  return partial as PublicCatalogQuery;
}

/**
 * Snapshot rows as they look in production: most groups carry one or two slot
 * rows (the DB hydration then adds the rest of the card preview).
 */
function truncatedSnapshot(): PublicSessionDto[] {
  const sessions = buildLiteEventsFixtureSessions();
  return sessions.map((session, index) => {
    const slots = session.upcomingSlots || [];
    if (slots.length <= 1) return session;
    const keep = index % 3 === 0 ? 1 : index % 3 === 1 ? 2 : 3;
    const upcomingSlots = slots.slice(0, keep);
    return { ...session, upcomingSlots, startsAt: upcomingSlots[0]?.startsAt ?? session.startsAt };
  });
}

test('date presets keep R2 filter semantics when the producer hydrates the card slots', async () => {
  const snapshot = truncatedSnapshot();
  const hydrated = emulateCatalogSlotHydration(snapshot);
  const changedRows = hydrated.filter((session, index) => session !== snapshot[index]).length;
  assert.ok(changedRows > 20, `hydration double must change rows, changed ${changedRows}`);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-lite-hydration-'));
  const now = Date.now();
  const store = new LiteEventsGenerationStore({ dir });
  try {
    const projection = buildLiteEventsProjection({
      sessions: hydrated,
      filterSessions: snapshot,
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
    const active = await store.resolveActive();
    assert.equal(active.status, 'ok');
    if (active.status !== 'ok') throw new Error('unreachable');

    const cases: PublicCatalogQuery[] = [];
    for (const city of ['moskva', 'Москва', 'kazan']) {
      for (const date of ['today', 'tomorrow', 'weekend', 'evening', 'all'] as const) {
        for (const sort of ['time', 'popular', 'price'] as const) {
          cases.push(query({ city, date, sort, limit: 24, offset: 0 }));
        }
      }
      cases.push(query({ city, limit: 24, offset: 0 }));
    }

    let mismatches = 0;
    let firstMismatch = '';
    for (const current of cases) {
      const expected = await buildPublicCatalogDtoFromSessions(snapshot, current, {
        hydrateSlots: async (rows) => emulateCatalogSlotHydration(rows),
      });
      const [cityDocument, facets] = await Promise.all([
        store.loadCityDocument(active, String(current.city)),
        store.loadFacetsDocument(active),
      ]);
      const actual = readLiteEventsCatalog({
        query: current,
        cityRows: cityDocument?.rows ?? [],
        facetRows: facets.rows,
        dict: facets.dict,
      });
      if (normalized(actual) !== normalized(expected)) {
        mismatches += 1;
        if (!firstMismatch) {
          firstMismatch = `${JSON.stringify(current)} lite total=${actual.total} r2 total=${expected.total}`;
        }
      }
    }
    assert.equal(mismatches, 0, `Lite diverged from R2 on ${mismatches}/${cases.length} queries; first: ${firstMismatch}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A real DB hydration replaces `upcomingSlots` with the rows the database has
 * ordered by `startsAt`, so a session the snapshot did not know can become the
 * primary: a daytime snapshot row turns into an evening card and vice versa.
 * R2 filters on the snapshot row (`matchesCatalogQuery` runs before
 * `hydrateCatalogUpcomingSlots`) and renders the card from the hydrated row, so
 * the two buckets are two different facts. The projection must accept that and
 * keep full parity on the date presets.
 */
test('a hydration that moves the primary slot keeps R2 filter semantics', async () => {
  const snapshot = buildLiteEventsFixtureSessions();
  const hydrated = emulateCatalogSlotHydrationWithMovedPrimary(snapshot);
  const dayToEvening = hydrated.filter(
    (session, index) =>
      session !== snapshot[index] && session.timeBucket !== snapshot[index]!.timeBucket,
  );
  const directions = { toEvening: 0, toDay: 0 };
  hydrated.forEach((session, index) => {
    const before = snapshot[index]!;
    if (session.timeBucket === before.timeBucket) return;
    const wasEvening = before.timeBucket === 'evening' || before.timeBucket === 'night';
    const isEvening = session.timeBucket === 'evening' || session.timeBucket === 'night';
    if (!wasEvening && isEvening) directions.toEvening += 1;
    if (wasEvening && !isEvening) directions.toDay += 1;
  });
  assert.ok(dayToEvening.length > 0, 'the double must move primary slots');
  assert.ok(directions.toEvening > 0, 'daytime snapshot rows must become evening cards');
  assert.ok(directions.toDay > 0, 'evening snapshot rows must become daytime cards');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-lite-hydration-primary-'));
  const now = Date.now();
  const store = new LiteEventsGenerationStore({ dir });
  try {
    const projection = buildLiteEventsProjection({
      sessions: hydrated,
      filterSessions: snapshot,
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
    const active = await store.resolveActive();
    assert.equal(active.status, 'ok');
    if (active.status !== 'ok') throw new Error('unreachable');

    const cases: PublicCatalogQuery[] = [];
    for (const city of ['moskva', 'kazan']) {
      for (const date of ['evening', 'today', 'tomorrow', 'weekend', 'all'] as const) {
        for (const sort of ['time', 'popular', 'price'] as const) {
          cases.push(query({ city, date, sort, limit: 24, offset: 0 }));
        }
      }
    }

    let mismatches = 0;
    let firstMismatch = '';
    for (const current of cases) {
      const expected = await buildPublicCatalogDtoFromSessions(snapshot, current, {
        hydrateSlots: async (rows) => emulateCatalogSlotHydrationWithMovedPrimary(rows),
      });
      const [cityDocument, facets] = await Promise.all([
        store.loadCityDocument(active, String(current.city ?? '')),
        store.loadFacetsDocument(active),
      ]);
      const actual = readLiteEventsCatalog({
        query: current,
        cityRows: cityDocument?.rows ?? [],
        facetRows: facets.rows,
        dict: facets.dict,
      });
      if (normalized(actual) !== normalized(expected)) {
        mismatches += 1;
        if (!firstMismatch) {
          firstMismatch = `${JSON.stringify(current)} lite total=${actual.total} r2 total=${expected.total}`;
        }
      }
    }
    assert.equal(mismatches, 0, `Lite diverged on ${mismatches}/${cases.length} queries; first: ${firstMismatch}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
