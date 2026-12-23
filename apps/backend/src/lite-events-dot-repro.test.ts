/**
 * DOT independent repro (stand `DOT-Lite-0fc82562-independent-repro.zip`) as a
 * permanent regression suite: the five checks that were already fixed at
 * `0fc82562` (8, 9, 10, 11a, 11b) plus the three that were still failing there
 * (12 recovery watermark, 13 future timestamp, 14 same-stat pointer replacement).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  liteEventsGenerationPath,
  publishLiteEventsGeneration,
  readLiteEventsPointer,
  resolveLiteEventsGeneration,
  rollbackLiteEventsGeneration,
} from './lite-events-generation.js';
import { LiteEventsGenerationStore } from './lite-events-store.js';
import {
  LITE_EVENTS_CITY_SCHEMA,
  LITE_EVENTS_FACETS_SCHEMA,
  LITE_EVENTS_MANIFEST_SCHEMA,
  liteEventsSha256,
  type LiteEventsManifest,
} from './lite-events-types.js';

const T = 1_800_000_000_000;
const H = 3_600_000;

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dot-lite-repro-'));
}

interface ReproInput {
  manifest: LiteEventsManifest;
  files: Map<string, string>;
  now: number;
  leaseMs: number;
  pruneGraceMs: number;
}

/** Same synthetic payload the DOT harness builds (one city document, one facet row). */
function input(
  seq: number,
  now: number,
  marker: string,
  docSeq = seq,
  source = now,
  built = now,
): ReproInput {
  const file = 'cities/c-1.json';
  const facetsFile = 'facets.json';
  const generation = { sequence: seq, builtAt: built };
  const cityBytes = JSON.stringify({
    schema: LITE_EVENTS_CITY_SCHEMA,
    generation: { ...generation, sequence: docSeq },
    rows: [{ id: marker, item: { id: marker } }],
  });
  const facetsBytes = JSON.stringify({
    schema: LITE_EVENTS_FACETS_SCHEMA,
    generation,
    rows: [{ id: marker }],
  });
  const ref = (name: string, body: string) => ({
    file: name,
    bytes: Buffer.byteLength(body),
    sha256: liteEventsSha256(body),
    events: 1,
  });
  return {
    manifest: {
      schema: LITE_EVENTS_MANIFEST_SCHEMA,
      sequence: seq,
      builtAt: built,
      sourceBuiltAt: source,
      validFrom: now,
      validUntil: now + 24 * H,
      cities: { moskva: ref(file, cityBytes) },
      facets: ref(facetsFile, facetsBytes),
    },
    files: new Map<string, string>([
      [file, cityBytes],
      [facetsFile, facetsBytes],
    ]),
    now,
    leaseMs: 24 * H,
    pruneGraceMs: 24 * H,
  };
}

test('8: warm store stops serving a generation once its source is too old', async () => {
  const dir = tempDir();
  try {
    let time = T;
    publish(dir, 1, T, 'a');
    const store = new LiteEventsGenerationStore({ dir, now: () => time });
    const active = await store.resolveActive();
    assert.equal(active.status, 'ok');
    if (active.status !== 'ok') throw new Error('unreachable');
    await store.loadCityDocument(active, 'moskva');

    time = T + 2 * H;
    assert.equal(resolveLiteEventsGeneration(dir, time).status, 'stale');
    assert.equal((await store.resolveActive()).status, 'stale');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('9: a document produced for another sequence is rejected', () => {
  const dir = tempDir();
  try {
    assert.throws(
      () => publishLiteEventsGeneration(dir, input(1, T, 'a', 777)),
      (error: unknown) => (error as { code?: string }).code === 'invalid_payload',
    );
    assert.equal(readLiteEventsPointer(dir), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('10: rollback refuses a target with a corrupt city document, then succeeds once repaired', () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T, 'a');
    publish(dir, 2, T + 100, 'b');
    const pointer = readLiteEventsPointer(dir)!;
    const file = path.join(liteEventsGenerationPath(dir, pointer.previous!), 'cities/c-1.json');
    const good = fs.readFileSync(file);
    fs.writeFileSync(file, 'broken');

    assert.throws(
      () => rollbackLiteEventsGeneration(dir, { now: T + 200 }),
      (error: unknown) => (error as { code?: string }).code === 'validation_failed',
    );
    assert.equal(readLiteEventsPointer(dir)?.current?.sequence, 2);

    fs.writeFileSync(file, good);
    rollbackLiteEventsGeneration(dir, { now: T + 201 });
    assert.equal(readLiteEventsPointer(dir)?.current?.sequence, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function publish(dir: string, seq: number, now: number, marker: string) {
  return publishLiteEventsGeneration(dir, input(seq, now, marker));
}

test('11a: a rolled-back sequence is not free for republication', () => {
  const dir = tempDir();
  try {
    publish(dir, 1, T, 'a');
    publish(dir, 2, T + 100, 'b');
    rollbackLiteEventsGeneration(dir, { now: T + 200 });
    assert.equal(readLiteEventsPointer(dir)?.watermark, 2);

    assert.throws(
      () => publish(dir, 2, T + 300, 'c'),
      (error: unknown) => (error as { code?: string }).code === 'sequence_not_newer',
    );
    assert.equal(readLiteEventsPointer(dir)?.current?.sequence, 1);
    publish(dir, 3, T + 400, 'd');
    assert.equal(readLiteEventsPointer(dir)?.current?.sequence, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('11b: a different manifest for the same sequence reloads city and facet documents', async () => {
  const dir = tempDir();
  const alt = tempDir();
  try {
    publish(dir, 1, T, 'aaa');
    publish(alt, 1, T, 'bbb');
    const store = new LiteEventsGenerationStore({ dir, now: () => T + 200 });
    const first = await store.resolveActive();
    assert.equal(first.status, 'ok');
    if (first.status !== 'ok') throw new Error('unreachable');
    assert.equal((await store.loadCityDocument(first, 'moskva'))?.rows[0]?.id, 'aaa');
    await store.loadFacetsDocument(first);

    fs.cpSync(path.join(alt, 'generations'), path.join(dir, 'generations'), { recursive: true });
    fs.copyFileSync(path.join(alt, 'pointer.json'), path.join(dir, 'pointer.json'));

    const second = await store.resolveActive();
    assert.equal(second.status, 'ok');
    if (second.status !== 'ok') throw new Error('unreachable');
    assert.notEqual(first.ref.manifestSha256, second.ref.manifestSha256);
    assert.equal((await store.loadCityDocument(second, 'moskva'))?.rows[0]?.id, 'bbb');
    assert.equal(((await store.loadFacetsDocument(second)).rows[0] as unknown as { id?: string })?.id, 'bbb');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(alt, { recursive: true, force: true });
  }
});

test('12: recovery after a corrupt pointer keeps the sequence watermark', () => {
  const dir = tempDir();
  try {
    publish(dir, 30, T, 'a');
    publish(dir, 31, T + 100, 'b');
    fs.writeFileSync(path.join(dir, 'pointer.json'), '{broken');

    // Recovery must not restart the sequence at 1.
    assert.throws(
      () => publishLiteEventsGeneration(dir, { ...input(1, T + 200, 'c'), recover: true }),
      (error: unknown) => (error as { code?: string }).code === 'sequence_not_newer',
    );
    assert.equal(readLiteEventsPointer(dir), null, 'a refused recovery leaves the pointer untouched');

    // A sequence above the recovered watermark is accepted and keeps it monotonic.
    const recovered = publishLiteEventsGeneration(dir, { ...input(32, T + 300, 'd'), recover: true });
    assert.equal(recovered.pointer.current?.sequence, 32);
    assert.equal(recovered.pointer.watermark, 32);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('12b: recovery with no trustworthy watermark fails closed', () => {
  const dir = tempDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
    // A corrupt pointer, no watermark file and no generation directories: nothing
    // tells us which sequences were already published.
    fs.writeFileSync(path.join(dir, 'pointer.json'), '{broken');
    assert.throws(
      () => publishLiteEventsGeneration(dir, { ...input(1, T, 'a'), recover: true }),
      (error: unknown) =>
        (error as { code?: string }).code === 'pointer_corrupt' &&
        /watermark cannot be recovered/.test((error as Error).message),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('13: a generation with future timestamps is rejected and never served', () => {
  const dir = tempDir();
  try {
    // sourceBuiltAt/builtAt 72 h ahead of the publisher clock.
    assert.throws(
      () => publishLiteEventsGeneration(dir, input(1, T, 'future', 1, T + 72 * H, T + 72 * H)),
      (error: unknown) => (error as { code?: string }).code === 'invalid_manifest',
    );
    assert.equal(readLiteEventsPointer(dir), null);

    // A generation published while the clock was ahead must not stay servable
    // forever: 2 h later the reader refuses it.
    const dir2 = tempDir();
    try {
      publishLiteEventsGeneration(dir2, input(1, T + 72 * H, 'future2', 1, T + 72 * H, T + 72 * H));
      assert.notEqual(resolveLiteEventsGeneration(dir2, T + 2 * H).status, 'ok');
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('14: a pointer replaced with the same size and mtime is still detected', async () => {
  const dir = tempDir();
  const alt = tempDir();
  try {
    publish(dir, 1, T, 'aaa');
    publish(alt, 1, T, 'bbb');
    const pointerFile = path.join(dir, 'pointer.json');
    const fixed = 1_700_000_000;
    fs.utimesSync(pointerFile, fixed, fixed);
    const store = new LiteEventsGenerationStore({ dir, now: () => T + 200 });
    const before = await store.resolveActive();
    assert.equal(before.status, 'ok');
    if (before.status !== 'ok') throw new Error('unreachable');
    await store.loadCityDocument(before, 'moskva');
    const statBefore = fs.statSync(pointerFile);

    // Atomic replacement that keeps both the size and the mtime of the pointer.
    fs.cpSync(path.join(alt, 'generations'), path.join(dir, 'generations'), { recursive: true });
    const tmp = path.join(dir, 'pointer.swap');
    fs.copyFileSync(path.join(alt, 'pointer.json'), tmp);
    fs.utimesSync(tmp, fixed, fixed);
    fs.renameSync(tmp, pointerFile);
    const statAfter = fs.statSync(pointerFile);
    assert.equal(statBefore.mtimeMs, statAfter.mtimeMs);
    assert.equal(statBefore.size, statAfter.size);

    const direct = resolveLiteEventsGeneration(dir, T + 200);
    assert.equal(direct.status, 'ok');
    if (direct.status !== 'ok') throw new Error('unreachable');
    const active = await store.resolveActive();
    assert.equal(active.status, 'ok');
    if (active.status !== 'ok') throw new Error('unreachable');
    assert.equal(active.ref.manifestSha256, direct.ref.manifestSha256, 'store must adopt the replaced pointer');
    assert.equal((await store.loadCityDocument(active, 'moskva'))?.rows[0]?.id, 'bbb');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(alt, { recursive: true, force: true });
  }
});
