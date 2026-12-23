import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CITY_FIRST_GENERATIONS_DIR,
  CITY_FIRST_LOCK_FILE,
  CITY_FIRST_LOCK_STALE_MS,
  CITY_FIRST_POINTER_FILE,
  CITY_FIRST_PUBLISHER_LOCK,
  CityFirstGenerationError,
  checkCityFirstReadiness,
  clearCityFirstGenerationReadCache,
  getCityFirstGenerationReadCacheStats,
  pruneCityFirstGenerations,
  publishCityFirstGeneration,
  readCityFirstGeneration,
  rollbackCityFirstGeneration,
  validateCityFirstPayload,
  type CityFirstPayload,
  type CityFirstPointer,
} from './city-first-generation.js';

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function tempDir(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cityfirst-generation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makePayload(marker: string, builtAt = NOW): CityFirstPayload {
  return {
    builtAt,
    marker,
    indexes: {
      destinationIndex: {
        moskva: [`s-${marker}-1`, `s-${marker}-2`],
        'sankt-peterburg': [`s-${marker}-3`],
      },
    },
  };
}

function readPointerFile(dir: string): CityFirstPointer {
  return JSON.parse(fs.readFileSync(path.join(dir, CITY_FIRST_POINTER_FILE), 'utf8')) as CityFirstPointer;
}

function expectCode(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: unknown) => (
    error instanceof CityFirstGenerationError && error.code === code
  ));
}

test('publish prepares, validates and adopts a generation that the reader resolves as current', (t) => {
  const dir = tempDir(t);
  const ref = publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: HOUR, now: NOW });

  assert.equal(ref.sequence, 1);
  assert.match(ref.sha256, /^[a-f0-9]{64}$/);
  assert.equal(ref.validFrom, NOW);
  assert.equal(ref.validUntil, NOW + HOUR);
  assert.ok(fs.existsSync(path.join(dir, CITY_FIRST_GENERATIONS_DIR, ref.file)));

  const pointer = readPointerFile(dir);
  assert.equal(pointer.version, 1);
  assert.equal(pointer.watermark, 1);
  assert.equal(pointer.current.sha256, ref.sha256);
  assert.equal(pointer.previous, null);

  const active = readCityFirstGeneration(dir, NOW + MINUTE);
  assert.ok(active);
  assert.equal(active.source, 'current');
  assert.equal(active.meta.sequence, 1);
  assert.equal(active.payload.marker, 'a');
  assert.deepEqual(active.payload.indexes.destinationIndex.moskva, ['s-a-1', 's-a-2']);
  assert.equal(active.leaseRemainingMs, HOUR - MINUTE);

  const readiness = checkCityFirstReadiness(dir, NOW + MINUTE);
  assert.equal(readiness.ready, true);
  assert.equal(readiness.reason, 'ok');
  assert.equal(readiness.source, 'current');
  assert.equal(readiness.watermark, 1);
  assert.equal(readiness.generation?.sequence, 1);
});

test('second publication keeps the previous generation usable once the new lease lapses', (t) => {
  const dir = tempDir(t);
  publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: 2 * HOUR, now: NOW });
  publishCityFirstGeneration(dir, {
    sequence: 2,
    payload: makePayload('b'),
    leaseMs: 30 * MINUTE,
    now: NOW + 10 * MINUTE,
  });

  const pointer = readPointerFile(dir);
  assert.equal(pointer.watermark, 2);
  assert.equal(pointer.current.sequence, 2);
  assert.equal(pointer.previous?.sequence, 1);

  const fresh = readCityFirstGeneration(dir, NOW + 20 * MINUTE);
  assert.equal(fresh?.source, 'current');
  assert.equal(fresh?.meta.sequence, 2);
  assert.equal(fresh?.payload.marker, 'b');

  // gen-2 lease ends at NOW + 40m; gen-1 is still inside its 2h lease
  const fallback = readCityFirstGeneration(dir, NOW + 45 * MINUTE);
  assert.equal(fallback?.source, 'previous');
  assert.equal(fallback?.meta.sequence, 1);
  assert.equal(fallback?.payload.marker, 'a');

  const readiness = checkCityFirstReadiness(dir, NOW + 45 * MINUTE);
  assert.equal(readiness.ready, true);
  assert.equal(readiness.source, 'previous');
  assert.equal(readiness.generation?.sequence, 1);
  assert.equal(readiness.watermark, 2);
});

test('a non-monotonic sequence is rejected and does not touch the active generation', (t) => {
  const dir = tempDir(t);
  publishCityFirstGeneration(dir, { sequence: 5, payload: makePayload('a'), leaseMs: HOUR, now: NOW });
  expectCode(
    () => publishCityFirstGeneration(dir, { sequence: 5, payload: makePayload('b'), leaseMs: HOUR, now: NOW }),
    'sequence_not_newer',
  );
  expectCode(
    () => publishCityFirstGeneration(dir, { sequence: 4, payload: makePayload('b'), leaseMs: HOUR, now: NOW }),
    'sequence_not_newer',
  );
  assert.equal(readCityFirstGeneration(dir, NOW)?.payload.marker, 'a');
  assert.equal(readPointerFile(dir).watermark, 5);
});

test('ENOENT: an empty directory is reported as missing and the reader fails closed', (t) => {
  const dir = tempDir(t);
  const readiness = checkCityFirstReadiness(dir, NOW);
  assert.deepEqual(readiness, {
    ready: false,
    reason: 'missing',
    source: null,
    generation: null,
    watermark: null,
    leaseRemainingMs: 0,
  });
  assert.equal(readCityFirstGeneration(dir, NOW), null);
});

test('invalid JSON pointer is reported as corrupt; recovery is explicit', (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, CITY_FIRST_POINTER_FILE), '{not json', 'utf8');

  assert.equal(checkCityFirstReadiness(dir, NOW).reason, 'corrupt');
  assert.equal(readCityFirstGeneration(dir, NOW), null);

  expectCode(
    () => publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: HOUR, now: NOW }),
    'pointer_corrupt',
  );

  const ref = publishCityFirstGeneration(dir, {
    sequence: 1,
    payload: makePayload('a'),
    leaseMs: HOUR,
    now: NOW,
    recover: true,
  });
  assert.equal(ref.sequence, 1);
  assert.equal(readPointerFile(dir).previous, null);
  const readiness = checkCityFirstReadiness(dir, NOW);
  assert.equal(readiness.ready, true);
  assert.equal(readiness.source, 'current');
});

test('a damaged current generation falls back to the previous one, then stays fail-closed', (t) => {
  const dir = tempDir(t);
  const first = publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: 2 * HOUR, now: NOW });
  const second = publishCityFirstGeneration(dir, { sequence: 2, payload: makePayload('b'), leaseMs: 2 * HOUR, now: NOW });

  // simulate a damaged payload file of the active generation
  fs.writeFileSync(path.join(dir, CITY_FIRST_GENERATIONS_DIR, second.file), '{"builtAt":1,"indexes":{}}', 'utf8');

  const fallback = readCityFirstGeneration(dir, NOW + MINUTE);
  assert.equal(fallback?.source, 'previous');
  assert.equal(fallback?.meta.sha256, first.sha256);

  const degraded = checkCityFirstReadiness(dir, NOW + MINUTE);
  assert.equal(degraded.ready, true);
  assert.equal(degraded.source, 'previous');

  // damage both generations: nothing usable, CityFirst stays fail-closed
  fs.rmSync(path.join(dir, CITY_FIRST_GENERATIONS_DIR, first.file));
  assert.equal(readCityFirstGeneration(dir, NOW + MINUTE), null);
  const broken = checkCityFirstReadiness(dir, NOW + MINUTE);
  assert.equal(broken.ready, false);
  assert.equal(broken.reason, 'corrupt');
});

test('payload without a usable destinationIndex is rejected before anything is written', (t) => {
  const dir = tempDir(t);
  const good = publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: HOUR, now: NOW });

  expectCode(
    () => publishCityFirstGeneration(dir, {
      sequence: 2,
      payload: { builtAt: NOW, indexes: {} } as unknown as CityFirstPayload,
      leaseMs: HOUR,
      now: NOW,
    }),
    'invalid_payload',
  );
  expectCode(
    () => publishCityFirstGeneration(dir, {
      sequence: 2,
      payload: { builtAt: NOW, indexes: { destinationIndex: { moskva: [] } } } as unknown as CityFirstPayload,
      leaseMs: HOUR,
      now: NOW,
    }),
    'invalid_payload',
  );
  assert.throws(
    () => validateCityFirstPayload({ builtAt: NOW, indexes: { destinationIndex: { moskva: 's-1' } } }),
    (error: unknown) => error instanceof CityFirstGenerationError && error.code === 'invalid_payload',
  );

  // the failed attempts left the active generation intact
  assert.equal(readCityFirstGeneration(dir, NOW)?.meta.sha256, good.sha256);
  assert.equal(readPointerFile(dir).watermark, 1);
});

test('expired lease makes the generation unusable and readiness reports it', (t) => {
  const dir = tempDir(t);
  publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: 5 * MINUTE, now: NOW });

  assert.ok(readCityFirstGeneration(dir, NOW + 4 * MINUTE));
  assert.equal(readCityFirstGeneration(dir, NOW + 5 * MINUTE), null);

  const readiness = checkCityFirstReadiness(dir, NOW + 5 * MINUTE);
  assert.equal(readiness.ready, false);
  assert.equal(readiness.reason, 'expired');
  assert.equal(readiness.watermark, 1);
});

test('publisher rejects a lease that does not cover publication time', (t) => {
  const dir = tempDir(t);
  expectCode(
    () => publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: 0, now: NOW }),
    'invalid_lease',
  );
  expectCode(
    () => publishCityFirstGeneration(dir, {
      sequence: 1,
      payload: makePayload('a'),
      leaseMs: HOUR,
      validFrom: NOW + MINUTE,
      now: NOW,
    }),
    'invalid_lease',
  );
  expectCode(
    () => publishCityFirstGeneration(dir, { sequence: 0, payload: makePayload('a'), leaseMs: HOUR, now: NOW }),
    'invalid_sequence',
  );
  assert.equal(readCityFirstGeneration(dir, NOW), null);
});

test('an exclusive publisher lock rejects a concurrent publication', (t) => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, CITY_FIRST_PUBLISHER_LOCK));

  expectCode(
    () => publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: HOUR, now: NOW }),
    'publisher_busy',
  );

  fs.rmdirSync(path.join(dir, CITY_FIRST_PUBLISHER_LOCK));
  publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: HOUR, now: NOW });
  assert.equal(readCityFirstGeneration(dir, NOW)?.meta.sequence, 1);
  assert.equal(fs.existsSync(path.join(dir, CITY_FIRST_PUBLISHER_LOCK)), false);
});

test('rollback swaps current with a still-usable previous generation', (t) => {
  const dir = tempDir(t);
  publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: 2 * HOUR, now: NOW });
  publishCityFirstGeneration(dir, { sequence: 2, payload: makePayload('b'), leaseMs: 2 * HOUR, now: NOW + MINUTE });
  assert.equal(readCityFirstGeneration(dir, NOW + 2 * MINUTE)?.meta.sequence, 2);

  const reverted = rollbackCityFirstGeneration(dir, NOW + 2 * MINUTE);
  assert.equal(reverted.sequence, 1);

  const active = readCityFirstGeneration(dir, NOW + 2 * MINUTE);
  assert.equal(active?.source, 'current');
  assert.equal(active?.meta.sequence, 1);
  assert.equal(readPointerFile(dir).previous?.sequence, 2);
});

test('a previous generation is kept only while it is usable; rollback without one is rejected', (t) => {
  const dir = tempDir(t);
  publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: 5 * MINUTE, now: NOW });
  publishCityFirstGeneration(dir, {
    sequence: 2,
    payload: makePayload('b'),
    leaseMs: HOUR,
    now: NOW + 10 * MINUTE,
  });

  assert.equal(readPointerFile(dir).previous, null);
  expectCode(() => rollbackCityFirstGeneration(dir, NOW + 11 * MINUTE), 'no_previous_generation');
});

test('a live publisher lock is never stolen, while a stale lock from a crashed publisher is reclaimed', (t) => {
  const dir = tempDir(t);
  const lock = path.join(dir, CITY_FIRST_PUBLISHER_LOCK);
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, CITY_FIRST_LOCK_FILE), JSON.stringify({ pid: 1, acquiredAt: NOW }), 'utf8');

  // A lock taken a minute ago is alive: publication must not touch it.
  expectCode(
    () => publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: HOUR, now: NOW + MINUTE }),
    'publisher_busy',
  );
  assert.equal(fs.existsSync(lock), true);

  // The same lock past the stale window belongs to a crashed publisher and is reclaimed once.
  const now = NOW + CITY_FIRST_LOCK_STALE_MS + 2 * MINUTE;
  const ref = publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: HOUR, now });
  assert.equal(ref.sequence, 1);
  assert.equal(fs.existsSync(lock), false);
  assert.equal(readCityFirstGeneration(dir, now)?.meta.sequence, 1);
});

test('a stale lock directory without an owner record is reclaimed by its own timestamp', (t) => {
  const dir = tempDir(t);
  const lock = path.join(dir, CITY_FIRST_PUBLISHER_LOCK);
  fs.mkdirSync(lock);
  const stale = new Date(NOW - CITY_FIRST_LOCK_STALE_MS - MINUTE);
  fs.utimesSync(lock, stale, stale);

  const ref = publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: HOUR, now: NOW });
  assert.equal(ref.sequence, 1);
  assert.equal(fs.existsSync(lock), false);
});

test('publishing prunes orphaned generations and abandoned temp files, keeping current and previous', (t) => {
  const dir = tempDir(t);
  const first = publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: 4 * HOUR, now: NOW });
  const second = publishCityFirstGeneration(dir, {
    sequence: 2,
    payload: makePayload('b'),
    leaseMs: 4 * HOUR,
    now: NOW + MINUTE,
  });
  const gensDir = path.join(dir, CITY_FIRST_GENERATIONS_DIR);
  assert.ok(fs.existsSync(path.join(gensDir, first.file)));

  const third = publishCityFirstGeneration(dir, { sequence: 3, payload: makePayload('c'), leaseMs: 4 * HOUR, now: NOW + 2 * MINUTE });
  assert.deepEqual(fs.readdirSync(gensDir).sort(), [second.file, third.file].sort());

  const abandonedPayloadTemp = path.join(gensDir, `${first.file}.tmp-99999-dead`);
  const abandonedPointerTemp = path.join(dir, `${CITY_FIRST_POINTER_FILE}.tmp-99999-dead`);
  fs.writeFileSync(abandonedPayloadTemp, '{}', 'utf8');
  fs.writeFileSync(abandonedPointerTemp, '{}', 'utf8');
  const old = new Date(Date.now() - 2 * HOUR);
  fs.utimesSync(abandonedPayloadTemp, old, old);
  fs.utimesSync(abandonedPointerTemp, old, old);

  const result = pruneCityFirstGenerations(dir);
  assert.deepEqual(
    result.removed.sort(),
    [path.basename(abandonedPayloadTemp), path.basename(abandonedPointerTemp)].sort(),
  );
  assert.equal(fs.existsSync(abandonedPayloadTemp), false);
  assert.equal(fs.existsSync(abandonedPointerTemp), false);
  assert.equal(fs.existsSync(path.join(gensDir, third.file)), true);
  assert.equal(fs.existsSync(path.join(gensDir, second.file)), true);
});

test('pruning keeps generations when the pointer is unreadable', (t) => {
  const dir = tempDir(t);
  const first = publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: HOUR, now: NOW });
  fs.writeFileSync(path.join(dir, CITY_FIRST_POINTER_FILE), '{not json', 'utf8');

  const result = pruneCityFirstGenerations(dir);
  assert.deepEqual(result.removed, []);
  assert.equal(fs.existsSync(path.join(dir, CITY_FIRST_GENERATIONS_DIR, first.file)), true);
});

test('reads are memoized per unchanged file and re-verified after any file change', (t) => {
  const dir = tempDir(t);
  clearCityFirstGenerationReadCache();
  const ref = publishCityFirstGeneration(dir, { sequence: 1, payload: makePayload('a'), leaseMs: 2 * HOUR, now: NOW });
  clearCityFirstGenerationReadCache();

  const before = getCityFirstGenerationReadCacheStats();
  const firstRead = readCityFirstGeneration(dir, NOW + MINUTE);
  const secondRead = readCityFirstGeneration(dir, NOW + 2 * MINUTE);
  assert.ok(firstRead && secondRead);
  assert.equal(secondRead.payload, firstRead.payload, 'unchanged generation must be served from the memo');
  const after = getCityFirstGenerationReadCacheStats();
  assert.equal(after.misses, before.misses + 1);
  assert.equal(after.hits, before.hits + 1);
  assert.ok(after.entries >= 1);
  assert.equal(checkCityFirstReadiness(dir, NOW + 3 * MINUTE).ready, true);

  // Rewriting the payload invalidates the memo and fails the digest check.
  const file = path.join(dir, CITY_FIRST_GENERATIONS_DIR, ref.file);
  fs.writeFileSync(file, '{"builtAt":1,"indexes":{"destinationIndex":{"moskva":["x"]}}}', 'utf8');
  assert.equal(readCityFirstGeneration(dir, NOW + 4 * MINUTE), null);

  clearCityFirstGenerationReadCache();
  assert.equal(getCityFirstGenerationReadCacheStats().entries, 0);
});
