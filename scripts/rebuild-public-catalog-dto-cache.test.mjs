import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { runCatalogDtoRebuild } from './rebuild-public-catalog-dto-cache.mjs';

const fixedNow = 1_800_000_000_000;

function createHarness({ rebuild, cleanup = async () => {}, cleanupError } = {}) {
  const records = [];
  let cleanupCalls = 0;
  let statCalls = 0;
  const stats = [
    { mtimeMs: fixedNow - 60_000, size: 100 },
    { mtimeMs: fixedNow + 1_000, size: 200 },
  ];
  return {
    records,
    get cleanupCalls() { return cleanupCalls; },
    options: {
      reason: 'test',
      startedAt: fixedNow,
      runId: `test-${Math.random()}`,
      loadDb: async () => ({
        disconnectPrisma: async () => {
          cleanupCalls += 1;
          await cleanup();
          if (cleanupError) throw cleanupError;
        },
      }),
      loadRuntime: async () => ({
        clearPublicCatalogDtoCache() {},
        async getPublicCatalogSessions() {
          if (rebuild) await rebuild();
          return [{ groupEventIds: ['event-1', 'event-2'], sessionCount: 3 }];
        },
        resolvePublicCatalogDiskCachePath: () => 'snapshot.json',
      }),
      stat() {
        const value = stats[Math.min(statCalls, stats.length - 1)];
        statCalls += 1;
        return value;
      },
      log(record) { records.push(record); },
    },
  };
}

test('disconnects Prisma after successful snapshot publication', async () => {
  const harness = createHarness();
  await runCatalogDtoRebuild(harness.options);

  assert.equal(harness.cleanupCalls, 1);
  assert.equal(harness.records.find((record) => record.event === 'public_catalog_rebuild_attempt_result')?.outcome, 'ok');
});

test('disconnects Prisma after rebuild failure and preserves the original error', async () => {
  const rebuildError = new Error('rebuild failed');
  const harness = createHarness({ rebuild: async () => { throw rebuildError; } });

  await assert.rejects(runCatalogDtoRebuild(harness.options), (error) => error === rebuildError);
  assert.equal(harness.cleanupCalls, 1);
});

test('cleanup failure does not hide the rebuild error', async () => {
  const rebuildError = new Error('rebuild failed');
  const harness = createHarness({
    rebuild: async () => { throw rebuildError; },
    cleanupError: new Error('disconnect failed'),
  });

  await assert.rejects(runCatalogDtoRebuild(harness.options), (error) => error === rebuildError);
  assert.ok(harness.records.some((record) => record.event === 'public_catalog_rebuild_cleanup_error'));
});

test('process exits after success and failure once cleanup releases a referenced handle', async () => {
  const moduleUrl = new URL('./rebuild-public-catalog-dto-cache.mjs', import.meta.url).href;
  const childSource = `
    import { runCatalogDtoRebuild } from ${JSON.stringify(moduleUrl)};
    const shouldFail = process.argv[1] === 'fail';
    const shouldFailImport = process.argv[1] === 'import-fail';
    let timer;
    let attemptResult;
    let cleanupAfterPublishedResult = false;
    await runCatalogDtoRebuild({
      startedAt: Date.now(),
      runId: 'child-test',
      loadDb: async () => {
        if (shouldFailImport) throw new Error('expected database module import failure');
        return {
          disconnectPrisma: async () => {
            cleanupAfterPublishedResult = attemptResult?.outcome === 'ok';
            clearInterval(timer);
          },
        };
      },
      loadRuntime: async () => {
        timer = setInterval(() => {}, 60_000);
        return {
          clearPublicCatalogDtoCache() {},
          async getPublicCatalogSessions() {
            if (shouldFail) throw new Error('expected test failure');
            return [];
          },
          resolvePublicCatalogDiskCachePath: () => 'snapshot.json',
        };
      },
      stat: (() => { let calls = 0; return () => ({ mtimeMs: Date.now() + (calls++ ? 1000 : -1000), size: 1 }); })(),
      log(record) {
        if (record.event === 'public_catalog_rebuild_attempt_result') attemptResult = record;
      },
    }).catch(() => { process.exitCode = 1; });
    process.stdout.write(JSON.stringify({ outcome: attemptResult?.outcome ?? null, cleanupAfterPublishedResult }) + '\\n');
  `;

  // Set the referenced handle before cleanup by starting it during runtime loading.
  const child = (mode) => spawnSync(process.execPath, ['--input-type=module', '-e', childSource, mode], {
    encoding: 'utf8',
    timeout: 3_000,
  });
  const success = child('success');
  const failure = child('fail');
  const importFailure = child('import-fail');

  assert.equal(success.error, undefined, success.error?.message);
  assert.equal(success.status, 0, success.stderr);
  assert.deepEqual(JSON.parse(success.stdout.trim()), { outcome: 'ok', cleanupAfterPublishedResult: true });
  assert.equal(failure.error, undefined, failure.error?.message);
  assert.equal(failure.status, 1, failure.stderr);
  assert.equal(importFailure.error, undefined, importFailure.error?.message);
  assert.equal(importFailure.status, 1, importFailure.stderr);
});
