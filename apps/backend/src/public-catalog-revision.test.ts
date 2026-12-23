import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  formatCatalogRevision,
  isLegacyCatalogSnapshot,
  readCatalogSnapshotOf,
  readCatalogSnapshotOfSessions,
} from './public-catalog.dto.js';

/**
 * QA 2026-12-22: a multi-page snapshot needs a real generation id from the
 * source instead of a wall-clock window. The catalog cut id is
 * `${snapshotVersion}:${builtAt}` of the in-memory snapshot.
 */
test('catalog revision is stable for one snapshot and changes when the cut is rebuilt', () => {
  const first = formatCatalogRevision(1766400000000, 3);
  assert.equal(first, '3:1766400000000');
  // Same cut: every page request returns the same id.
  assert.equal(formatCatalogRevision(1766400000000, 3), first);
  // Rebuilt / adopted cut: new builtAt -> new id.
  assert.notEqual(formatCatalogRevision(1766400001000, 3), first);
  // Snapshot format change: version is part of the identity.
  assert.notEqual(formatCatalogRevision(1766400010000, 2), first);
});

test('catalog revision is absent when the snapshot has no build timestamp', () => {
  assert.equal(formatCatalogRevision(null, 3), null);
  assert.equal(formatCatalogRevision(undefined, 3), null);
  assert.equal(formatCatalogRevision(0, 3), null);
  assert.equal(formatCatalogRevision(Number.NaN, 3), null);
  assert.equal(formatCatalogRevision(1766400000000, null), '0:1766400000000');
  assert.equal(formatCatalogRevision(1766400000000.9, undefined), '0:1766400000000');
});

/**
 * QA 2026-12-23: rows and revision must come from the same cache object. A
 * background rebuild/adopt during SQL slot hydration used to swap the cache
 * after the rows were taken, so old-cut rows carried the new-cut id and two
 * incompatible pages passed the consumer's generation check.
 */
test('rows and revision are bound to the same snapshot object', () => {
  const oldRows = [{ id: 'old-1' }] as never[];
  const newRows = [{ id: 'new-1' }] as never[];
  const oldCache = { sessions: oldRows, builtAt: 1766400000000, snapshotVersion: 3 };
  const newCache = { sessions: newRows, builtAt: 1766400005000, snapshotVersion: 3 };

  const fromOld = readCatalogSnapshotOf(oldCache);
  // Adopt of a newer cut happens after the rows were taken: the old read must
  // keep its own revision and rows.
  const fromNew = readCatalogSnapshotOf(newCache);
  assert.equal(fromOld.revision, '3:1766400000000');
  assert.equal(fromNew.revision, '3:1766400005000');
  assert.notEqual(fromOld.revision, fromNew.revision);
  assert.equal(fromOld.sessions, oldRows);
  assert.equal(fromNew.sessions, newRows);
  // A cache object without a build timestamp yields no revision (fail closed).
  assert.equal(readCatalogSnapshotOf({ sessions: oldRows }).revision, null);
  assert.equal(readCatalogSnapshotOf(null).revision, null);
  // The snapshot format travels with the rows so date-range code can decide
  // whether a legacy rebuild is required from the captured cut, not the live cache.
  assert.equal(fromOld.snapshotVersion, 3);
  assert.equal(readCatalogSnapshotOf({ sessions: oldRows, builtAt: 1, snapshotVersion: 2 }).snapshotVersion, 2);
  assert.equal(readCatalogSnapshotOf({ sessions: oldRows, builtAt: 1 }).snapshotVersion, null);
  // Rows without object identity in the live cache must never be labelled with
  // a common revision (heterogeneous rows fail closed).
  const detached = readCatalogSnapshotOfSessions([{ id: 'detached' }] as never[]);
  assert.equal(detached.revision, null);
  assert.equal(detached.snapshotVersion, null);
  assert.deepEqual(detached.sessions, [{ id: 'detached' }]);
});

test('legacy snapshot format is detected from the captured snapshot', () => {
  assert.equal(isLegacyCatalogSnapshot({ snapshotVersion: null }), true);
  assert.equal(isLegacyCatalogSnapshot({ snapshotVersion: 1 }), true);
  assert.equal(isLegacyCatalogSnapshot({ snapshotVersion: 2 }), true);
  assert.equal(isLegacyCatalogSnapshot({ snapshotVersion: 3 }), false);
  assert.equal(isLegacyCatalogSnapshot({ snapshotVersion: 4 }), false);
});

test('the DTO captures the revision with the rows before the first await', () => {
  const source = readFileSync(new URL('./public-catalog.dto.ts', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('export async function buildPublicCatalogDto'));
  const dto = body.slice(0, body.indexOf('\nexport async function getPublicCatalogSessions'));

  // The DTO takes the revision from the selection that captured it with the rows.
  assert.match(dto, /const \{ byIds, sourceSessions, filtered, revision \} = await resolveCatalogSelection\(query\)/);
  assert.match(dto, /catalogRevision: revision,/);
  // A late read of the live cache would relabel old rows after a swap.
  assert.equal(/catalogRevision:\s*currentCatalogRevision\(\)/.test(dto), false);

  const selection = source.slice(source.indexOf('async function resolveCatalogSelection'));
  const selectionBody = selection.slice(0, selection.indexOf('function hydrateCatalogBeforeRanking'));
  // Rows + revision come from one snapshot read.
  assert.match(selectionBody, /let snapshot = await readPublicCatalogSnapshot\(query\.refresh === 1\)/);
  // A legacy v1/v2 date-range query rebuilds FIRST, then derives every row and
  // the revision from the rebuilt snapshot (the old cut's ids cannot prune it).
  assert.match(selectionBody, /if \(hasDateRange && isLegacyCatalogSnapshot\(snapshot\)\) \{\s*snapshot = await readPublicCatalogSnapshot\(true\);\s*\}/);
  assert.match(selectionBody, /const revision = snapshot\.revision/);
  assert.equal(/currentCatalogRevision\(\)/.test(selectionBody), false);
  assert.equal(/catalogCache\?\.snapshotVersion/.test(selectionBody), false);
  assert.equal(/candidateIds/.test(selectionBody), false);
  assert.equal(/filterPublicCatalogSessionsByDateRange/.test(selectionBody), false);
  assert.match(selectionBody, /filterSessionsByDateSlots\(sourceSessions/);
  assert.match(selectionBody, /return \{ byIds, sourceSessions, filtered, revision \}/);

  const snapshotReader = source.slice(source.indexOf('async function readPublicCatalogSnapshot'));
  const snapshotBody = snapshotReader.slice(0, snapshotReader.indexOf('export async function getPublicCatalogSessions'));
  // Warm/SWR/cold-hit/cold-stale paths capture the revision from the very
  // object whose rows they return.
  assert.equal((snapshotBody.match(/return readCatalogSnapshotOf\(cached\)/g) || []).length, 4);
  // Rebuilt arrays are bound by identity to the cache object that adopted them.
  assert.equal((snapshotBody.match(/return catalogSnapshotOfSessions\(sessions\)/g) || []).length, 2);
  // The public reader derives from the same snapshot read.
  const publicReader = snapshotReader.slice(snapshotReader.indexOf('export async function getPublicCatalogSessions'));
  assert.match(publicReader, /const snapshot = await readPublicCatalogSnapshot\(forceRefresh\)/);

  // A rebuild must return the array adoptCatalogCache actually stored: adopt
  // may remap rows, and an unmapped return loses revision on the identity check.
  const rebuild = source.slice(source.indexOf('function scheduleInlineCatalogRebuild'));
  assert.match(rebuild, /const adoptedSessions = measureRebuildStageSync\('adopt_memory_cache'/);
  assert.match(rebuild, /return adoptedSessions;/);
  assert.equal(/return sessionsWithEventPages;/.test(rebuild), false);
});
