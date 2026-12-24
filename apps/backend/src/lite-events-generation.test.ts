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
import {
  liteEventsSha256,
  type LiteEventsManifest,
  type LitePointer,
} from './lite-events-types.js';

const T0 = 1_800_000_000_000;

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-lite-gen-'));
}

function publish(dir: string, sequence: number, now: number, leaseMs = 60_000) {
  const sessions = buildLiteEventsFixtureSessions();
  const projection = buildLiteEventsProjection({ sessions, sequence, sourceBuiltAt: now, builtAt: now });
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

    const rolled = rollbackLiteEventsGeneration(dir, { now: T0 + 7_000 });
    assert.equal(rolled.restored.sequence, 1);
    assert.equal(readLiteEventsPointer(dir)?.current?.sequence, 1);
    assert.equal(readLiteEventsPointer(dir)?.previous, null, 'the replaced generation becomes retired, not previous');
    assert.equal(readLiteEventsPointer(dir)?.retired.some((entry) => entry.ref.sequence === 2), true);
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
      sourceBuiltAt: realNow + 2_000,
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
    const publishWithGrace = (sequence: number, now: number, pruneGraceMs: number) => {
      const projection = buildLiteEventsProjection({
        sessions: buildLiteEventsFixtureSessions(),
        sequence,
        sourceBuiltAt: now,
        builtAt: now,
      });
      return publishLiteEventsGeneration(dir, {
        manifest: projection.manifest,
        files: projection.files,
        leaseMs: 60_000,
        now,
        pruneGraceMs,
      });
    };

    // Default grace: gen1 becomes retired when gen3 is published and stays on disk.
    const third = publishWithGrace(3, T0 + 2_000, 10 * 60_000);
    assert.deepEqual(third.pruned, [], 'fresh generations must survive the grace window');
    assert.equal(fs.existsSync(path.join(generationsRoot, nameOf(first.ref))), true);
    assert.deepEqual(
      readLiteEventsPointer(dir)?.retired.map((entry) => entry.ref.sequence),
      [1],
      'a generation dropped from the pointer is tracked as retired',
    );

    // Counterexample 5: the directory of a generation dropped a moment ago is old
    // (built an hour ago). The grace window runs from the moment it left the
    // pointer, so the directory must survive this publication.
    const old = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(path.join(generationsRoot, nameOf(first.ref)), old, old);
    const fourth = publishWithGrace(4, T0 + 3_000, 10 * 60_000);
    assert.deepEqual(fourth.pruned, [], 'a recently retired generation must survive an old directory mtime');
    assert.equal(fs.existsSync(path.join(generationsRoot, nameOf(first.ref))), true);

    // The grace window runs out: the next publication removes every retired generation.
    const fifth = publishWithGrace(5, T0 + 4_000, 0);
    assert.deepEqual(
      [...fifth.pruned].sort(),
      [nameOf(first.ref), nameOf(second.ref), nameOf(third.ref)].sort(),
      'retired generations must be removed once the grace window is over',
    );
    assert.equal(fs.existsSync(path.join(generationsRoot, nameOf(fourth.ref))), true, 'previous generation stays');
    assert.equal(fs.existsSync(path.join(generationsRoot, nameOf(fifth.ref))), true, 'current generation stays');
    assert.deepEqual(readLiteEventsPointer(dir)?.retired, [], 'pruned entries leave the pointer');

    // The surviving pair still resolves, and rollback still works after pruning.
    const resolved = resolveLiteEventsGeneration(dir, T0 + 5_000);
    assert.equal(resolved.status, 'ok');
    if (resolved.status === 'ok') assert.equal(resolved.ref.sequence, 5);
    assert.equal(rollbackLiteEventsGeneration(dir, { now: T0 + 5_000 }).restored.sequence, 4);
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
          sourceBuiltAt: T0 + 1_000,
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

test('the city document cache is bounded by bytes, not only by count', async () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T0, 600_000);
    const probe = new LiteEventsGenerationStore({ dir, now: () => T0 + 1_000 });
    const active = await probe.resolveActive();
    assert.equal(active.status, 'ok');
    if (active.status !== 'ok') throw new Error('unreachable');
    const moskvaBytes = active.manifest.cities.moskva!.bytes;
    const kazanBytes = active.manifest.cities.kazan!.bytes;
    assert.ok(moskvaBytes > 0 && kazanBytes > 0);

    // Budget holds one city document only: the second load must evict the first.
    const tight = new LiteEventsGenerationStore({
      dir,
      now: () => T0 + 1_000,
      maxCachedCityBytes: Math.max(moskvaBytes, kazanBytes),
      maxCachedCities: 32,
    });
    const tightActive = await tight.resolveActive();
    if (tightActive.status !== 'ok') throw new Error('unreachable');
    const first = await tight.loadCityDocument(tightActive, 'moskva');
    assert.ok(first && first.rows.length > 0);
    assert.equal(tight.metrics.cachedCityBytes, moskvaBytes);
    const second = await tight.loadCityDocument(tightActive, 'kazan');
    assert.ok(second && second.rows.length > 0);
    assert.equal(tight.metrics.cityDocumentEvictions, 1, 'the byte budget evicts the least recently used document');
    assert.equal(tight.metrics.cachedCityBytes, kazanBytes);
    // Eviction costs a reload but never changes what the reader returns.
    const reloaded = await tight.loadCityDocument(tightActive, 'moskva');
    assert.deepEqual(reloaded, first);
    assert.equal(tight.metrics.cityDocumentLoads, 3);

    // A budget that fits every fixture city keeps them all.
    const roomy = new LiteEventsGenerationStore({
      dir,
      now: () => T0 + 1_000,
      maxCachedCityBytes: moskvaBytes + kazanBytes + 1024 * 1024,
      maxCachedCities: 32,
    });
    const roomyActive = await roomy.resolveActive();
    if (roomyActive.status !== 'ok') throw new Error('unreachable');
    await roomy.loadCityDocument(roomyActive, 'moskva');
    await roomy.loadCityDocument(roomyActive, 'kazan');
    await roomy.loadCityDocument(roomyActive, 'moskva');
    assert.equal(roomy.metrics.cityDocumentEvictions, 0);
    assert.equal(roomy.metrics.cityDocumentLoads, 2);
    assert.equal(roomy.metrics.cityDocumentCacheHits, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the memory contract is explicit: oversized city documents and pinned facets', async () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T0, 600_000);
    const probe = new LiteEventsGenerationStore({ dir, now: () => T0 + 1_000 });
    const active = await probe.resolveActive();
    if (active.status !== 'ok') throw new Error('unreachable');
    const moskvaBytes = active.manifest.cities.moskva!.bytes;

    // A budget smaller than one document: the document is still served and cached
    // alone, and the metrics say so instead of pretending the budget held.
    const tiny = new LiteEventsGenerationStore({
      dir,
      now: () => T0 + 1_000,
      maxCachedCityBytes: Math.max(1, Math.floor(moskvaBytes / 2)),
    });
    const tinyActive = await tiny.resolveActive();
    if (tinyActive.status !== 'ok') throw new Error('unreachable');
    assert.equal(tiny.metrics.cityCacheBudgetBytes, Math.floor(moskvaBytes / 2));
    const oversized = await tiny.loadCityDocument(tinyActive, 'moskva');
    assert.ok(oversized && oversized.rows.length > 0, 'an oversized city is still servable');
    assert.equal(tiny.metrics.oversizedCityDocuments, 1, 'the oversized load is counted');
    assert.equal(tiny.metrics.cachedCityBytes, moskvaBytes, 'it is cached alone');
    // The pinned facet index is reported separately and never charged to the budget.
    const facets = await tiny.loadFacetsDocument(tinyActive);
    assert.ok(facets.rows.length > 0);
    assert.equal(tiny.metrics.pinnedFacetBytes, active.manifest.facets.bytes);
    assert.equal(tiny.metrics.cachedCityBytes, moskvaBytes, 'pinning facets does not evict city documents');
    // A far larger document does not multiply the oversize count on cache hits.
    await tiny.loadCityDocument(tinyActive, 'moskva');
    assert.equal(tiny.metrics.oversizedCityDocuments, 1);
    // Dropping the caches releases the accounting.
    tiny.clearCaches();
    assert.equal(tiny.metrics.cachedCityBytes, 0);
    assert.equal(tiny.metrics.pinnedFacetBytes, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a fresh lease cannot make an old source snapshot servable', () => {
  const dir = tempDir();
  try {
    // Generation published from a snapshot that was built at T0.
    publish(dir, 1, T0, 24 * 60 * 60_000);
    assert.equal(resolveLiteEventsGeneration(dir, T0 + 30 * 60_000).status, 'ok');

    // Past the source age limit the reader refuses the generation even though the
    // lease still covers `now`: republishing the same snapshot with a fresh lease
    // does not make the data fresh.
    const stale = resolveLiteEventsGeneration(dir, T0 + 2 * 60 * 60_000);
    assert.equal(stale.status, 'stale');
    assert.equal(resolveLiteEventsGeneration(dir, T0 + 2 * 60 * 60_000, { maxSourceAgeMs: 3 * 60 * 60_000 }).status, 'ok');

    // The publisher rejects an old source at publication time as well.
    const oldSource = buildLiteEventsProjection({
      sessions: buildLiteEventsFixtureSessions(),
      sequence: 2,
      sourceBuiltAt: T0,
      builtAt: T0 + 2 * 60 * 60_000,
    });
    assert.throws(
      () =>
        publishLiteEventsGeneration(dir, {
          manifest: oldSource.manifest,
          files: oldSource.files,
          leaseMs: 60_000,
          now: T0 + 2 * 60 * 60_000,
        }),
      isCode('invalid_manifest'),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rollback refuses a generation whose lease no longer covers now', () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T0, 60_000);
    publish(dir, 2, T0 + 1_000, 300_000);
    const before = readLiteEventsPointer(dir);
    const rollbackNow = T0 + 70_000; // gen1 lease ended at T0 + 60_000

    assert.throws(() => rollbackLiteEventsGeneration(dir, { now: rollbackNow }), isCode('invalid_lease'));
    const after = readLiteEventsPointer(dir);
    assert.equal(after?.current?.sequence, before?.current?.sequence, 'pointer must not move on a refused rollback');
    assert.equal(after?.previous?.sequence, before?.previous?.sequence);
    // The reader agrees: the expired previous is not servable, current still is.
    assert.equal(resolveLiteEventsGeneration(dir, rollbackNow).status, 'ok');
    // Inside the lease the rollback works.
    assert.equal(rollbackLiteEventsGeneration(dir, { now: T0 + 2_000 }).restored.sequence, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a payload that is not a generation document is rejected at publication', () => {
  const dir = tempDir();
  try {
    const build = () => buildLiteEventsProjection({
      sessions: buildLiteEventsFixtureSessions(),
      sequence: 1,
      sourceBuiltAt: T0,
      builtAt: T0,
    });

    // 1. invalid JSON with a matching sha256
    const brokenJson = build();
    const cityFile = brokenJson.manifest.cities.moskva!.file;
    const brokenBody = '{"schema":"daibilet-lite-events-city-v3","rows":[';
    brokenJson.files.set(cityFile, brokenBody);
    for (const [key, entry] of Object.entries(brokenJson.manifest.cities)) {
      if (entry.file === cityFile) {
        brokenJson.manifest.cities[key] = { ...entry, sha256: liteEventsSha256(brokenBody), bytes: Buffer.byteLength(brokenBody) };
      }
    }
    assert.throws(
      () => publishLiteEventsGeneration(dir, { manifest: brokenJson.manifest, files: brokenJson.files, leaseMs: 60_000, now: T0 }),
      isCode('invalid_payload'),
    );

    // 2. valid JSON, wrong document shape (a facets schema in a city file)
    const wrongShape = build();
    const wrongBody = JSON.stringify({ schema: 'daibilet-lite-events-facets-v3', generation: { sequence: 1, builtAt: T0 }, rows: [] });
    wrongShape.files.set(cityFile, wrongBody);
    for (const [key, entry] of Object.entries(wrongShape.manifest.cities)) {
      if (entry.file === cityFile) {
        wrongShape.manifest.cities[key] = { ...entry, sha256: liteEventsSha256(wrongBody), bytes: Buffer.byteLength(wrongBody) };
      }
    }
    assert.throws(
      () => publishLiteEventsGeneration(dir, { manifest: wrongShape.manifest, files: wrongShape.files, leaseMs: 60_000, now: T0 }),
      isCode('invalid_payload'),
    );

    // 3. row count that does not match the manifest
    const truncated = build();
    const doc = JSON.parse(truncated.files.get(cityFile)!) as { rows: unknown[] };
    doc.rows = doc.rows.slice(0, 1);
    const truncatedBody = JSON.stringify(doc);
    truncated.files.set(cityFile, truncatedBody);
    for (const [key, entry] of Object.entries(truncated.manifest.cities)) {
      if (entry.file === cityFile) {
        truncated.manifest.cities[key] = { ...entry, sha256: liteEventsSha256(truncatedBody), bytes: Buffer.byteLength(truncatedBody) };
      }
    }
    assert.throws(
      () => publishLiteEventsGeneration(dir, { manifest: truncated.manifest, files: truncated.files, leaseMs: 60_000, now: T0 }),
      isCode('invalid_payload'),
    );

    // Nothing was published by the rejected attempts.
    assert.equal(readLiteEventsPointer(dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a document that is not valid JSON is reported as document_corrupt, not a SyntaxError', async () => {
  const dir = tempDir();
  try {
    const projection = buildLiteEventsProjection({
      sessions: buildLiteEventsFixtureSessions(),
      sequence: 1,
      sourceBuiltAt: T0,
      builtAt: T0,
    });
    const manifest = structuredClone(projection.manifest) as LiteEventsManifest;
    const files = new Map(projection.files);
    const cityFile = manifest.cities.moskva!.file;
    const brokenBody = '{"schema":"daibilet-lite-events-city-v3","rows":[';
    files.set(cityFile, brokenBody);
    const brokenSha = liteEventsSha256(brokenBody);
    // The manifest matches the broken bytes, so the digest check passes and only
    // the parse can fail - exactly what a buggy producer would have written.
    for (const [key, entry] of Object.entries(manifest.cities)) {
      if (entry.file === cityFile) {
        manifest.cities[key] = { ...entry, sha256: brokenSha, bytes: Buffer.byteLength(brokenBody) };
      }
    }
    manifest.validFrom = T0;
    manifest.validUntil = T0 + 60_000;

    const manifestBody = `${JSON.stringify(manifest)}\n`;
    const manifestSha256 = liteEventsSha256(manifestBody);
    const generationDir = liteEventsGenerationPath(dir, { sequence: 1, manifestSha256 });
    fs.mkdirSync(path.join(generationDir, 'cities'), { recursive: true });
    for (const [file, body] of files) {
      const full = path.join(generationDir, file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, body);
    }
    fs.writeFileSync(path.join(generationDir, 'manifest.json'), manifestBody);
    const pointer: LitePointer = {
      version: 3,
      current: {
        sequence: 1,
        manifestSha256,
        sourceBuiltAt: T0,
        builtAt: T0,
        validFrom: T0,
        validUntil: T0 + 60_000,
      },
      previous: null,
      retired: [],
      watermark: 1,
    };
    fs.writeFileSync(path.join(dir, 'pointer.json'), `${JSON.stringify(pointer)}\n`);

    const store = new LiteEventsGenerationStore({ dir, now: () => T0 + 1_000 });
    const active = await store.resolveActive();
    assert.equal(active.status, 'ok', 'the manifest itself is valid');
    if (active.status !== 'ok') throw new Error('unreachable');
    await assert.rejects(
      () => store.loadCityDocument(active, 'moskva'),
      (error: unknown) =>
        error instanceof LiteEventsGenerationError &&
        error.code === 'document_corrupt' &&
        /not valid JSON/.test(error.message),
    );
    // A healthy city document of the same generation still loads.
    const healthy = await store.loadCityDocument(active, 'kazan');
    assert.ok(healthy && healthy.rows.length > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Write a generation directory and pointer by hand, bypassing publication. */
function writeRawGeneration(
  dir: string,
  manifest: LiteEventsManifest,
  files: Map<string, string | Buffer>,
  options: { previous?: LitePointer['current']; watermark?: number } = {},
): LitePointer {
  const manifestBody = `${JSON.stringify(manifest)}\n`;
  const manifestSha256 = liteEventsSha256(manifestBody);
  const generationDir = liteEventsGenerationPath(dir, { sequence: manifest.sequence, manifestSha256 });
  fs.mkdirSync(generationDir, { recursive: true });
  for (const [file, body] of files) {
    const full = path.join(generationDir, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
  fs.writeFileSync(path.join(generationDir, 'manifest.json'), manifestBody);
  const pointer: LitePointer = {
    version: 3,
    current: {
      sequence: manifest.sequence,
      manifestSha256,
      sourceBuiltAt: manifest.sourceBuiltAt,
      builtAt: manifest.builtAt,
      validFrom: manifest.validFrom,
      validUntil: manifest.validUntil,
    },
    previous: options.previous ?? null,
    retired: [],
    watermark: options.watermark ?? manifest.sequence,
  };
  fs.writeFileSync(path.join(dir, 'pointer.json'), `${JSON.stringify(pointer)}\n`);
  return pointer;
}

test('a cached generation stops being served once its source is too old', async () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T0, 24 * 60 * 60_000); // long lease, source built at T0
    let now = T0 + 1_000;
    const store = new LiteEventsGenerationStore({ dir, now: () => now });
    const cached = await store.resolveActive();
    assert.equal(cached.status, 'ok');

    // Advance past the source age limit while the lease still covers `now` and the
    // pointer has not changed: the store's cache hit must apply the same rule as
    // the direct resolver instead of serving the cached generation forever.
    now = T0 + 2 * 60 * 60_000;
    assert.equal(resolveLiteEventsGeneration(dir, now).status, 'stale');
    assert.equal((await store.resolveActive()).status, 'stale');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a document built for another generation is rejected at publication', () => {
  const dir = tempDir();
  try {
    const sessions = buildLiteEventsFixtureSessions();
    const projection = buildLiteEventsProjection({ sessions, sequence: 1, sourceBuiltAt: T0, builtAt: T0 });
    const foreign = buildLiteEventsProjection({ sessions, sequence: 777, sourceBuiltAt: T0, builtAt: T0 });
    const cityFile = projection.manifest.cities.moskva!.file;
    // Same bytes contract (schema, row count, digest) but the document says it
    // belongs to generation 777.
    const foreignBody = foreign.files.get(foreign.manifest.cities.moskva!.file)!;
    projection.files.set(cityFile, foreignBody);
    for (const [key, entry] of Object.entries(projection.manifest.cities)) {
      if (entry.file === cityFile) {
        projection.manifest.cities[key] = {
          ...entry,
          sha256: liteEventsSha256(foreignBody),
          bytes: Buffer.byteLength(foreignBody),
        };
      }
    }
    assert.throws(
      () => publishLiteEventsGeneration(dir, { manifest: projection.manifest, files: projection.files, leaseMs: 60_000, now: T0 }),
      (error: unknown) =>
        error instanceof LiteEventsGenerationError &&
        error.code === 'invalid_payload' &&
        /belongs to generation 777/.test(error.message),
    );
    assert.equal(readLiteEventsPointer(dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rollback refuses a generation whose documents are broken', () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T0, 600_000);
    publish(dir, 2, T0 + 1_000, 600_000);
    const target = readLiteEventsPointer(dir)?.previous;
    assert.equal(target?.sequence, 1);
    const targetDir = liteEventsGenerationPath(dir, target!);
    const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, 'manifest.json'), 'utf8')) as LiteEventsManifest;
    const cityFile = path.join(targetDir, manifest.cities.moskva!.file);
    const original = fs.readFileSync(cityFile);
    fs.writeFileSync(cityFile, Buffer.from(original.toString('utf8').replace('Москва', 'Тверь')));

    assert.throws(
      () => rollbackLiteEventsGeneration(dir, { now: T0 + 2_000 }),
      isCode('validation_failed'),
      'a target with a broken document must not take the pointer',
    );
    assert.equal(readLiteEventsPointer(dir)?.current?.sequence, 2, 'pointer must stay on the serving generation');

    // Repaired bytes: the same rollback now succeeds.
    fs.writeFileSync(cityFile, original);
    const rolled = rollbackLiteEventsGeneration(dir, { now: T0 + 2_000 });
    assert.equal(rolled.restored.sequence, 1);
    assert.equal(resolveLiteEventsGeneration(dir, T0 + 2_000).status, 'ok');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a rolled-back sequence cannot be republished with other content', () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T0, 600_000);
    publish(dir, 2, T0 + 1_000, 600_000);
    rollbackLiteEventsGeneration(dir, { now: T0 + 2_000 });
    const afterRollback = readLiteEventsPointer(dir);
    assert.equal(afterRollback?.current?.sequence, 1);
    assert.equal(afterRollback?.watermark, 2, 'the watermark never goes back');

    // Republishing 2 (free in current/previous again) would put different content
    // under a sequence readers may still have cached.
    assert.throws(() => publish(dir, 2, T0 + 3_000), isCode('sequence_not_newer'));
    const third = publish(dir, 3, T0 + 4_000);
    assert.equal(third.pointer.current?.sequence, 3);
    assert.equal(third.pointer.watermark, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the store keys its document cache on the full generation identity', async () => {
  const dir = tempDir();
  try {
    const sessions = buildLiteEventsFixtureSessions();
    const first = buildLiteEventsProjection({ sessions, sequence: 1, sourceBuiltAt: T0, builtAt: T0 });
    first.manifest.validFrom = T0;
    first.manifest.validUntil = T0 + 600_000;
    const pointerA = writeRawGeneration(dir, first.manifest, first.files);
    const store = new LiteEventsGenerationStore({ dir, now: () => T0 + 1_000 });
    const activeA = await store.resolveActive();
    assert.equal(activeA.status, 'ok');
    if (activeA.status !== 'ok') throw new Error('unreachable');
    const cityA = await store.loadCityDocument(activeA, 'moskva');
    assert.ok(cityA && cityA.rows.length > 0);
    const titleA = cityA!.rows[0]!.title;

    // A different generation that happens to reuse sequence 1 (same sequence, new
    // manifest digest): the cache must key on the identity, not on the sequence.
    const second = buildLiteEventsProjection({
      sessions: sessions.map((session) => ({ ...session, title: `${session.title} v2` })),
      sequence: 1,
      sourceBuiltAt: T0,
      builtAt: T0,
    });
    second.manifest.validFrom = T0;
    second.manifest.validUntil = T0 + 600_000;
    const pointerB = writeRawGeneration(dir, second.manifest, second.files);
    assert.notEqual(pointerB.current?.manifestSha256, pointerA.current?.manifestSha256);

    const activeB = await store.resolveActive();
    assert.equal(activeB.status, 'ok');
    if (activeB.status !== 'ok') throw new Error('unreachable');
    assert.equal(activeB.ref.manifestSha256, pointerB.current?.manifestSha256);
    const cityB = await store.loadCityDocument(activeB, 'moskva');
    assert.ok(cityB && cityB.rows.length > 0);
    assert.equal(cityB!.rows[0]!.title, `${titleA} v2`, 'documents of the new generation must be reloaded');
    assert.equal(store.metrics.cityDocumentCacheHits, 0, 'the old entry must not be reused');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a timestamp inside the clock skew is tolerated, beyond it is rejected', () => {
  const dir = tempDir();
  try {
    // 60 s ahead: inside MAX_CLOCK_SKEW_MS, the generation is accepted and served.
    const inside = buildLiteEventsProjection({
      sessions: buildLiteEventsFixtureSessions(),
      sequence: 1,
      sourceBuiltAt: T0 + 60_000,
      builtAt: T0 + 60_000,
    });
    publishLiteEventsGeneration(dir, { manifest: inside.manifest, files: inside.files, leaseMs: 600_000, now: T0 });
    assert.equal(resolveLiteEventsGeneration(dir, T0 + 1_000).status, 'ok');

    // 10 min ahead: outside the skew, the publisher refuses it.
    const outside = buildLiteEventsProjection({
      sessions: buildLiteEventsFixtureSessions(),
      sequence: 2,
      sourceBuiltAt: T0 + 10 * 60_000,
      builtAt: T0 + 10 * 60_000,
    });
    assert.throws(
      () => publishLiteEventsGeneration(dir, { manifest: outside.manifest, files: outside.files, leaseMs: 600_000, now: T0 }),
      isCode('invalid_manifest'),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a cached generation with future timestamps is dropped when the clock moves back', async () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T0, 600_000);
    let now = T0 + 1_000;
    const store = new LiteEventsGenerationStore({ dir, now: () => now });
    assert.equal((await store.resolveActive()).status, 'ok');

    // NTP correction backwards: the cached generation is now 10 min "in the future".
    now = T0 - 10 * 60_000;
    assert.equal(resolveLiteEventsGeneration(dir, now).status, 'corrupt');
    assert.equal((await store.resolveActive()).status, 'corrupt', 'cache hit must not serve future-dated generation');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing pointer does not reset the sequence watermark', () => {
  const dir = tempDir();
  try {
    publish(dir, 5, T0, 600_000);
    fs.rmSync(path.join(dir, 'pointer.json'));
    assert.equal(readLiteEventsPointer(dir), null);

    assert.throws(() => publish(dir, 1, T0 + 1_000), isCode('sequence_not_newer'));
    fs.rmSync(path.join(dir, 'pointer.json'), { force: true });
    const next = publish(dir, 6, T0 + 2_000);
    assert.equal(next.pointer.current?.sequence, 6);
    assert.equal(next.pointer.watermark, 6);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

