/**
 * DAIBILET Lite generation store: publication, lease, sha verification,
 * single-flight loading, generation switch and rollback.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  LITE_EVENTS_LOCK_FILE,
  LiteEventsGenerationError,
  liteEventsGenerationPath,
  publishLiteEventsGeneration,
  readLiteEventsPointer,
  resolveLiteEventsGeneration,
  rollbackLiteEventsGeneration,
} from './lite-events-generation.js';
import { buildLiteEventsFixtureSessions } from './lite-events-fixture.js';
import { buildLiteEventsProjection } from './lite-events-projection.js';
import { LiteEventsGenerationStore } from './lite-events-store.js';

const T0 = 1_800_000_000_000;

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-lite-gen-'));
}

function publish(dir: string, sequence: number, now: number, leaseMs = 60_000) {
  const sessions = buildLiteEventsFixtureSessions();
  const projection = buildLiteEventsProjection({ sessions, sequence, builtAt: now });
  return {
    ...publishLiteEventsGeneration(dir, { manifest: projection.manifest, files: projection.files, leaseMs, now }),
    manifest: projection.manifest,
  };
}

function isCode(code: string) {
  return (error: unknown) => error instanceof LiteEventsGenerationError && error.code === code;
}

test('publish, resolve, rollback and sequence rules', () => {
  const dir = tempDir();
  try {
    const first = publish(dir, 1, T0);
    assert.equal(first.pointer.current?.sequence, 1);
    assert.equal(first.pointer.previous, null);
    assert.equal(first.ref.validFrom, T0);
    assert.equal(first.ref.validUntil, T0 + 60_000);
    const resolved = resolveLiteEventsGeneration(dir, T0 + 1_000);
    assert.equal(resolved.status, 'ok');
    if (resolved.status !== 'ok') throw new Error('unreachable');
    assert.equal(resolved.source, 'current');
    assert.equal(resolved.manifest.sequence, 1);

    const second = publish(dir, 2, T0 + 5_000);
    assert.equal(second.pointer.current?.sequence, 2);
    assert.equal(second.pointer.previous?.sequence, 1);
    assert.equal(resolveLiteEventsGeneration(dir, T0 + 6_000).status, 'ok');
    assert.throws(() => publish(dir, 2, T0 + 7_000), isCode('sequence_not_newer'));
    assert.throws(() => publish(dir, 1, T0 + 7_000), isCode('sequence_not_newer'));

    const rolled = rollbackLiteEventsGeneration(dir);
    assert.equal(rolled.restored.sequence, 1);
    assert.equal(readLiteEventsPointer(dir)?.current?.sequence, 1);
    assert.equal(readLiteEventsPointer(dir)?.previous?.sequence, 2);
    const afterRollback = resolveLiteEventsGeneration(dir, T0 + 8_000);
    assert.equal(afterRollback.status, 'ok');
    if (afterRollback.status === 'ok') assert.equal(afterRollback.ref.sequence, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('expired current falls back to previous, then the reader fails closed', () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T0, 120_000);
    publish(dir, 2, T0 + 50_000, 30_000);
    const current = resolveLiteEventsGeneration(dir, T0 + 60_000);
    assert.equal(current.status, 'ok');
    if (current.status === 'ok') {
      assert.equal(current.source, 'current');
      assert.equal(current.ref.sequence, 2);
    }
    const fallback = resolveLiteEventsGeneration(dir, T0 + 100_000);
    assert.equal(fallback.status, 'ok');
    if (fallback.status === 'ok') {
      assert.equal(fallback.source, 'previous');
      assert.equal(fallback.ref.sequence, 1);
    }
    assert.equal(resolveLiteEventsGeneration(dir, T0 + 130_000).status, 'expired');
    assert.equal(resolveLiteEventsGeneration(tempDir(), T0).status, 'missing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('publisher lock is exclusive, stale locks are reclaimed, corrupt pointer needs recovery', () => {
  const dir = tempDir();
  try {
    const realNow = Date.now();
    const lockPath = path.join(dir, LITE_EVENTS_LOCK_FILE);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(lockPath, '{"pid":1}');
    assert.throws(() => publish(dir, 1, realNow), isCode('publisher_busy'));
    const old = new Date(realNow - 60 * 60 * 1000);
    fs.utimesSync(lockPath, old, old);
    const published = publish(dir, 1, realNow, 60_000);
    assert.equal(published.pointer.current?.sequence, 1);
    assert.equal(fs.existsSync(lockPath), false, 'lock must be released after publish');

    fs.writeFileSync(path.join(dir, 'pointer.json'), '{not-json');
    assert.throws(() => publish(dir, 2, realNow + 1_000), isCode('pointer_corrupt'));
    const projection = buildLiteEventsProjection({
      sessions: buildLiteEventsFixtureSessions(),
      sequence: 3,
      builtAt: realNow + 2_000,
    });
    const recovered = publishLiteEventsGeneration(dir, {
      manifest: projection.manifest,
      files: projection.files,
      leaseMs: 60_000,
      now: realNow + 2_000,
      recover: true,
    });
    assert.equal(recovered.pointer.current?.sequence, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('corrupt document is rejected by sha; corrupt current manifest falls back to previous', async () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T0, 300_000);
    const second = publish(dir, 2, T0 + 1_000, 300_000);
    const store = new LiteEventsGenerationStore({ dir, now: () => T0 + 2_000 });
    const active = await store.resolveActive();
    assert.equal(active.status, 'ok');
    if (active.status !== 'ok') throw new Error('unreachable');

    const cityEntry = second.manifest.cities.moskva!;
    const cityPath = path.join(liteEventsGenerationPath(dir, second.ref), cityEntry.file);
    const originalCity = fs.readFileSync(cityPath);
    fs.writeFileSync(cityPath, Buffer.from(originalCity.toString('utf8').replace('Москва', 'Тверь')));
    await assert.rejects(() => store.loadCityDocument(active, 'moskva'), isCode('document_corrupt'));
    fs.writeFileSync(cityPath, originalCity);

    const manifestPath = path.join(liteEventsGenerationPath(dir, second.ref), 'manifest.json');
    fs.appendFileSync(manifestPath, ' ');
    const fresh = new LiteEventsGenerationStore({ dir, now: () => T0 + 3_000 });
    const fallback = await fresh.resolveActive();
    assert.equal(fallback.status, 'ok');
    if (fallback.status === 'ok') {
      assert.equal(fallback.source, 'previous');
      assert.equal(fallback.ref.sequence, 1);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('superseded generations are pruned and the grace window protects fresh ones', async () => {
  const dir = tempDir();
  try {
    const first = publish(dir, 1, T0);
    const second = publish(dir, 2, T0 + 1_000);
    const generationsRoot = path.join(dir, 'generations');
    const nameOf = (ref: { sequence: number; manifestSha256: string }) =>
      path.basename(liteEventsGenerationPath(dir, ref));

    // Default grace: nothing unreferenced is deleted while it is younger than the window.
    const third = publish(dir, 3, T0 + 2_000);
    assert.deepEqual(third.pruned, [], 'fresh generations must survive the grace window');
    assert.equal(fs.existsSync(path.join(generationsRoot, nameOf(first.ref))), true);

    // Age the dropped generations, keep the reachable ones untouched.
    const old = new Date(Date.now() - 60 * 60 * 1000);
    for (const ref of [first.ref, second.ref]) {
      fs.utimesSync(path.join(generationsRoot, nameOf(ref)), old, old);
    }
    const fourth = publish(dir, 4, T0 + 3_000);
    assert.deepEqual(
      [...fourth.pruned].sort(),
      [nameOf(first.ref), nameOf(second.ref)].sort(),
      'generations outside current/previous must be removed',
    );
    assert.equal(fs.existsSync(path.join(generationsRoot, nameOf(third.ref))), true, 'previous generation stays');
    assert.equal(fs.existsSync(path.join(generationsRoot, nameOf(fourth.ref))), true, 'current generation stays');

    // The surviving pair still resolves, and rollback still works after pruning.
    const resolved = resolveLiteEventsGeneration(dir, T0 + 4_000);
    assert.equal(resolved.status, 'ok');
    if (resolved.status === 'ok') assert.equal(resolved.ref.sequence, 4);
    assert.equal(rollbackLiteEventsGeneration(dir).restored.sequence, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('abandoned temporary generation directories are cleaned up after the grace window', () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T0);
    const generationsRoot = path.join(dir, 'generations');
    const abandoned = path.join(generationsRoot, '.tmp-99-crashed');
    fs.mkdirSync(abandoned, { recursive: true });
    fs.writeFileSync(path.join(abandoned, 'manifest.json'), '{}');
    const old = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(abandoned, old, old);
    const fresh = path.join(generationsRoot, '.tmp-100-inflight');
    fs.mkdirSync(fresh, { recursive: true });

    const pruned = publishLiteEventsGeneration(dir, {
      ...(() => {
        const projection = buildLiteEventsProjection({
          sessions: buildLiteEventsFixtureSessions(),
          sequence: 2,
          builtAt: T0 + 1_000,
        });
        return { manifest: projection.manifest, files: projection.files };
      })(),
      leaseMs: 60_000,
      now: T0 + 1_000,
    });
    assert.deepEqual(pruned.pruned, ['.tmp-99-crashed'], 'only the abandoned temporary directory is removed');
    assert.equal(fs.existsSync(abandoned), false);
    assert.equal(fs.existsSync(fresh), true, 'a temporary directory younger than the grace window is left alone');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('city documents load single-flight, cache per generation and drop on switch', async () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T0, 600_000);
    let now = T0 + 1_000;
    const store = new LiteEventsGenerationStore({ dir, now: () => now });
    const active = await store.resolveActive();
    assert.equal(active.status, 'ok');
    if (active.status !== 'ok') throw new Error('unreachable');

    const [first, second, byName] = await Promise.all([
      store.loadCityDocument(active, 'moskva'),
      store.loadCityDocument(active, 'moskva'),
      store.loadCityDocument(active, 'Москва'),
    ]);
    assert.equal(first, second);
    assert.ok(byName && byName.rows.length > 0);
    assert.equal(await store.loadCityDocument(active, 'unknown-city'), null);
    const afterFirst = store.metrics;
    assert.equal(afterFirst.cityDocumentLoads, 1, 'concurrent reads share one load');
    assert.equal(afterFirst.documentParses, 1);
    assert.equal(afterFirst.cityDocumentCacheHits, 0, 'inflight requests are single-flight, not cache hits');

    await store.loadCityDocument(active, 'moskva');
    assert.equal(store.metrics.cityDocumentCacheHits, 1);
    assert.equal(store.metrics.cityDocumentLoads, 1);

    await store.loadFacetsDocument(active);
    await store.loadFacetsDocument(active);
    assert.equal(store.metrics.facetDocumentLoads, 1);
    assert.equal(store.metrics.facetDocumentCacheHits, 1);

    now = T0 + 10_000;
    publish(dir, 2, now, 600_000);
    const next = await store.resolveActive();
    assert.equal(next.status, 'ok');
    if (next.status !== 'ok') throw new Error('unreachable');
    assert.equal(next.ref.sequence, 2);
    assert.equal(store.metrics.generationSwitches, 2, 'adopt and switch are counted');
    await store.loadCityDocument(next, 'moskva');
    await store.loadFacetsDocument(next);
    assert.equal(store.metrics.cityDocumentLoads, 2, 'new generation reloads the city document');
    assert.equal(store.metrics.facetDocumentLoads, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
