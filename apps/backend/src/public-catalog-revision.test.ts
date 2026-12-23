import assert from 'node:assert/strict';
import test from 'node:test';

import { formatCatalogRevision } from './public-catalog.dto.js';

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
  assert.notEqual(formatCatalogRevision(1766400000000, 2), first);
});

test('catalog revision is absent when the snapshot has no build timestamp', () => {
  assert.equal(formatCatalogRevision(null, 3), null);
  assert.equal(formatCatalogRevision(undefined, 3), null);
  assert.equal(formatCatalogRevision(0, 3), null);
  assert.equal(formatCatalogRevision(Number.NaN, 3), null);
  assert.equal(formatCatalogRevision(1766400000000, null), '0:1766400000000');
  assert.equal(formatCatalogRevision(1766400000000.9, undefined), '0:1766400000000');
});
