import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { formatCatalogRevision, readCatalogSnapshotOf } from './public-catalog.dto.js';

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
  assert.match(selectionBody, /const snapshot = await readPublicCatalogSnapshot\(query\.refresh === 1\)/);
  assert.match(selectionBody, /let revision = snapshot\.revision/);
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
});
