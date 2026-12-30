/**
 * INC.504.4 / INC.504.5c: rebuild public catalog DTO cache in Catalog Worker
 * (systemd timer / flock'd cron / optional child spawn).
 * Writes var/cache/public-catalog-dto.json (+ v2 indexes) for API Soft-SWR.
 *
 * Usage:
 *   node scripts/rebuild-public-catalog-dto-cache.mjs
 *   node scripts/rebuild-public-catalog-dto-cache.mjs --reason=cron
 *
 * Env:
 *   DAIBILET_PUBLIC_CATALOG_DISK_CACHE - snapshot path
 *   DATABASE_URL / .env as usual
 *   Pair API with DAIBILET_CATALOG_REBUILD_MODE=off
 */
import path from 'node:path';
import { createRequire } from 'node:module';
import { statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backendRequire = createRequire(new URL('../apps/backend/package.json', import.meta.url));

async function loadRuntime() {
  const [{ getPublicCatalogSessions, clearPublicCatalogDtoCache }, { resolvePublicCatalogDiskCachePath }] =
    await Promise.all([
      import('../apps/backend/src/public-catalog.dto.ts'),
      import('../apps/backend/src/public-catalog-disk-cache.ts'),
    ]);
  return { getPublicCatalogSessions, clearPublicCatalogDtoCache, resolvePublicCatalogDiskCachePath };
}

export async function runCatalogDtoRebuild({
  reason = process.argv.find((arg) => arg.startsWith('--reason='))?.slice('--reason='.length) || 'cli',
  startedAt = Date.now(),
  runId = process.env.DAIBILET_CATALOG_REBUILD_RUN_ID || `${process.pid}-${startedAt}`,
  // Resolve from the backend package, which declares @daibilet/db. The root
  // script is outside that package's dependency lookup context.
  loadDb = async () => import(pathToFileURL(backendRequire.resolve('@daibilet/db')).href),
  loadRuntime: loadRuntimeFn = loadRuntime,
  stat = statSync,
  log = (record) => console.log(JSON.stringify(record)),
} = {}) {
  if (process.env.DAIBILET_CATALOG_DELIVERY_ROLE === 'consumer' ||
      process.env.DAIBILET_PG_TRANSACTIONAL_CATALOG === '1') {
    throw new Error('Local DTO rebuild is disabled on a catalog pointer reader');
  }
  if (!process.env.DAIBILET_CATALOG_REBUILD_RUN_ID) {
    process.env.DAIBILET_CATALOG_REBUILD_RUN_ID = runId;
  }

  process.chdir(rootDir);
  // Force inline rebuild in this process (never spawn another child).
  process.env.DAIBILET_CATALOG_REBUILD_MODE = 'inline';
  delete process.env.DAIBILET_WEB_PORT;
  delete process.env.NEXT_RUNTIME;

  log({
    event: 'public_catalog_rebuild_script_started',
    runId,
    reason,
    startedAt: new Date(startedAt).toISOString(),
  });

  let disconnectPrisma;
  let rebuildError;
  try {
    ({ disconnectPrisma } = await loadDb());
    const { getPublicCatalogSessions, clearPublicCatalogDtoCache, resolvePublicCatalogDiskCachePath } =
      await loadRuntimeFn();

    const diskPath = resolvePublicCatalogDiskCachePath();
    let previousSnapshotAgeMs = null;
    let previousSnapshotBytes = null;
    let previousSnapshotMtimeMs = null;
    try {
      const previousStat = stat(diskPath);
      previousSnapshotAgeMs = Math.max(0, startedAt - previousStat.mtimeMs);
      previousSnapshotBytes = previousStat.size;
      previousSnapshotMtimeMs = previousStat.mtimeMs;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    log({
      event: 'public_catalog_rebuild_attempt',
      runId,
      reason,
      startedAt: new Date(startedAt).toISOString(),
      previousSnapshotAgeMs,
      previousSnapshotBytes,
    });

    clearPublicCatalogDtoCache();
    const sessions = await getPublicCatalogSessions(true, { hydrateSlots: false });
    let diskCacheBytes = null;
    let diskCacheMtime = null;
    let diskCacheMtimeMs = null;
    try {
      const diskStat = stat(diskPath);
      diskCacheBytes = diskStat.size;
      diskCacheMtime = new Date(diskStat.mtimeMs).toISOString();
      diskCacheMtimeMs = diskStat.mtimeMs;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    const representedEventCount = sessions.reduce(
      (count, session) => count + (session.groupEventIds?.length || session.groupedEventsCount || 1),
      0,
    );
    const representedSlotCount = sessions.reduce(
      (count, session) => count + Math.max(0, Number(session.sessionCount) || session.upcomingSlots?.length || 0),
      0,
    );
    const snapshotPublished = diskCacheMtimeMs != null && (
      previousSnapshotMtimeMs == null || diskCacheMtimeMs > previousSnapshotMtimeMs
    );
    log({
      event: 'public_catalog_rebuild_attempt_result',
      runId,
      outcome: snapshotPublished ? 'ok' : 'cache_not_published',
      reason,
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: new Date().toISOString(),
      elapsedMs: Date.now() - startedAt,
      catalogItemCount: sessions.length,
      representedEventCount,
      representedSlotCount,
      diskCache: diskPath,
      diskCacheMtime,
      diskCacheAgeMs: diskCacheMtime ? Math.max(0, Date.now() - Date.parse(diskCacheMtime)) : null,
      diskCacheBytes,
    });
    if (!snapshotPublished) process.exitCode = 1;
  } catch (error) {
    rebuildError = error;
    throw error;
  } finally {
    if (disconnectPrisma) {
      try {
        await disconnectPrisma();
      } catch (error) {
        log({
          event: 'public_catalog_rebuild_cleanup_error',
          runId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorCode: error && typeof error === 'object' && 'code' in error ? error.code : undefined,
        });
        // Preserve the rebuild error if both rebuild and cleanup fail.
        if (!rebuildError) process.exitCode = 1;
      }
    }
  }
}

async function main() {
  const reason = process.argv.find((arg) => arg.startsWith('--reason='))?.slice('--reason='.length) || 'cli';
  const startedAt = Date.now();
  const runId = process.env.DAIBILET_CATALOG_REBUILD_RUN_ID || `${process.pid}-${startedAt}`;
  try {
    await runCatalogDtoRebuild({ reason, startedAt, runId });
  } catch (error) {
    console.error(JSON.stringify({
      event: 'public_catalog_rebuild_attempt_result',
      runId,
      outcome: 'error',
      reason,
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: new Date().toISOString(),
      elapsedMs: Date.now() - startedAt,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorCode: error && typeof error === 'object' && 'code' in error ? error.code : undefined,
    }));
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
