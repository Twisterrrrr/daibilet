import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PublicCatalogRebuildLockBusyError, withPublicCatalogRebuildLock } from './public-catalog-rebuild-lock.js';

test('direct inline rebuild lock excludes concurrent work and releases on completion', {
  skip: process.platform !== 'linux',
}, async () => {
  const oldLock = process.env.DAIBILET_CATALOG_REBUILD_LOCK;
  const oldLocked = process.env.DAIBILET_CATALOG_REBUILD_LOCKED;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'daibilet-catalog-lock-'));
  process.env.DAIBILET_CATALOG_REBUILD_LOCK = path.join(directory, 'catalog.lock');
  delete process.env.DAIBILET_CATALOG_REBUILD_LOCKED;
  try {
    let entered!: () => void;
    let finish!: () => void;
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
    const finishPromise = new Promise<void>((resolve) => { finish = resolve; });
    const first = withPublicCatalogRebuildLock(async () => {
      entered();
      await finishPromise;
      return 'first';
    });
    await enteredPromise;
    assert.equal(statSync(path.join(directory, 'catalog.lock')).mode & 0o777, 0o666);
    await assert.rejects(
      withPublicCatalogRebuildLock(async () => 'second'),
      (error) => error instanceof PublicCatalogRebuildLockBusyError,
    );
    finish();
    assert.equal(await first, 'first');
    assert.equal(await withPublicCatalogRebuildLock(async () => 'after-release'), 'after-release');
  } finally {
    if (oldLock == null) delete process.env.DAIBILET_CATALOG_REBUILD_LOCK;
    else process.env.DAIBILET_CATALOG_REBUILD_LOCK = oldLock;
    if (oldLocked == null) delete process.env.DAIBILET_CATALOG_REBUILD_LOCKED;
    else process.env.DAIBILET_CATALOG_REBUILD_LOCKED = oldLocked;
    await rm(directory, { recursive: true, force: true });
  }
});
