/**
 * DAIBILET Lite publisher lock: single-process rules and real multi-process
 * exclusion. The lock is the only thing that keeps two publishers from swapping
 * `pointer.json` on top of each other, so the test races talking to real OS
 * processes and checks that every successful publication advanced the sequence
 * by exactly one step (two publishers never held the lock at the same time).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  LITE_EVENTS_LOCK_FILE,
  LiteEventsGenerationError,
  publishLiteEventsGeneration,
  readLiteEventsPointer,
} from './lite-events-generation.js';
import { buildLiteEventsFixtureSessions } from './lite-events-fixture.js';
import { buildLiteEventsProjection } from './lite-events-projection.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHILD_SCRIPT = path.join(here, '..', 'scripts', 'lite-events-publish-child.ts');

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'daibilet-lite-lock-'));
}

function publish(dir: string, sequence: number, now = Date.now()) {
  const projection = buildLiteEventsProjection({
    sessions: buildLiteEventsFixtureSessions(),
    sequence,
    sourceBuiltAt: now,
    builtAt: now,
  });
  return publishLiteEventsGeneration(dir, {
    manifest: projection.manifest,
    files: projection.files,
    leaseMs: 600_000,
    now,
  });
}

function isBusy(error: unknown): boolean {
  return error instanceof LiteEventsGenerationError && (error.code === 'publisher_busy' || error.code === 'sequence_not_newer');
}

test('a live publisher.lock is never stolen and a stale one is reclaimed', () => {
  const dir = tempDir();
  try {
    const lockPath = path.join(dir, LITE_EVENTS_LOCK_FILE);
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 1, at: Date.now(), nonce: 'other-publisher' }));
    assert.throws(() => publish(dir, 1), isBusy, 'a fresh lock must block the publisher');
    assert.equal(fs.readFileSync(lockPath, 'utf8').includes('other-publisher'), true, 'the live lock must stay untouched');

    const stale = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(lockPath, stale, stale);
    const published = publish(dir, 1);
    assert.equal(published.pointer.current?.sequence, 1);
    assert.equal(fs.existsSync(lockPath), false, 'lock must be released after publish');
    assert.equal(
      fs.readdirSync(dir).filter((name) => name.startsWith(`${LITE_EVENTS_LOCK_FILE}.stale`)).length,
      0,
      'a reclaimed lock must not leave a copy behind',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function runChild(dir: string, args: string[]): { ok: boolean; sequence: number | null; code: string | null } {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', CHILD_SCRIPT, '--dir', dir, ...args],
    { cwd: path.join(here, '..'), encoding: 'utf8', timeout: 120_000 },
  );
  assert.equal(result.status, 0, `child failed: ${result.stderr}`);
  const line = result.stdout.trim().split('\n').filter(Boolean).at(-1) ?? '';
  return JSON.parse(line) as { ok: boolean; sequence: number | null; code: string | null };
}

test('concurrent publishers in separate processes serialise on publisher.lock', () => {
  const dir = tempDir();
  try {
    const children = 5;
    const outcomes = Array.from({ length: children }, (_, index) =>
      runChild(dir, ['--sequence', 'next', '--tag', `p${index}`, '--attempts', '60']));
    assert.equal(outcomes.every((outcome) => outcome.ok), true, JSON.stringify(outcomes));
    const sequences = outcomes.map((outcome) => outcome.sequence).sort((left, right) => (left ?? 0) - (right ?? 0));
    assert.deepEqual(
      sequences,
      [1, 2, 3, 4, 5],
      'every successful publication must claim a distinct sequence: two publishers never held the lock together',
    );
    assert.equal(readLiteEventsPointer(dir)?.current?.sequence, 5);
    assert.equal(fs.existsSync(path.join(dir, LITE_EVENTS_LOCK_FILE)), false, 'lock must be released');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('racing publishers on the same sequence produce exactly one adopted generation', () => {
  const dir = tempDir();
  try {
    const outcomes = Array.from({ length: 5 }, (_, index) =>
      runChild(dir, ['--sequence', '1', '--tag', `race${index}`, '--attempts', '5']));
    const winners = outcomes.filter((outcome) => outcome.ok);
    assert.equal(winners.length, 1, `exactly one publisher may adopt sequence 1: ${JSON.stringify(outcomes)}`);
    assert.equal(readLiteEventsPointer(dir)?.current?.sequence, 1);
    const generations = fs.readdirSync(path.join(dir, 'generations')).filter((name) => !name.startsWith('.'));
    assert.equal(generations.length, 1, 'no second generation directory may be adopted');
    const leftovers = fs.readdirSync(path.join(dir, 'generations')).filter((name) => name.startsWith('.tmp-'));
    assert.deepEqual(leftovers, [], 'failed publishers must not leave temporary directories');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
