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
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(rootDir);

// Force inline rebuild in this process (never spawn another child).
process.env.DAIBILET_CATALOG_REBUILD_MODE = 'inline';
delete process.env.DAIBILET_WEB_PORT;
delete process.env.NEXT_RUNTIME;

const reasonArg = process.argv.find((arg) => arg.startsWith('--reason='));
const reason = reasonArg ? reasonArg.slice('--reason='.length) : 'cli';
const attemptStartedAt = Date.now();
const runId = process.env.DAIBILET_CATALOG_REBUILD_RUN_ID || `${process.pid}-${attemptStartedAt}`;
process.env.DAIBILET_CATALOG_REBUILD_RUN_ID = runId;
console.log(JSON.stringify({
  event: 'public_catalog_rebuild_script_started',
  runId,
  reason,
  startedAt: new Date(attemptStartedAt).toISOString(),
}));

async function main() {
  const startedAt = attemptStartedAt;
  const { getPublicCatalogSessions, clearPublicCatalogDtoCache } = await import(
    '../apps/backend/src/public-catalog.dto.ts'
  );
  const { resolvePublicCatalogDiskCachePath } = await import(
    '../apps/backend/src/public-catalog-disk-cache.ts'
  );

  const diskPath = resolvePublicCatalogDiskCachePath();
  let previousSnapshotAgeMs = null;
  let previousSnapshotBytes = null;
  let previousSnapshotMtimeMs = null;
  try {
    const previousStat = statSync(diskPath);
    previousSnapshotAgeMs = Math.max(0, startedAt - previousStat.mtimeMs);
    previousSnapshotBytes = previousStat.size;
    previousSnapshotMtimeMs = previousStat.mtimeMs;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  console.log(JSON.stringify({
    event: 'public_catalog_rebuild_attempt',
    runId,
    reason,
    startedAt: new Date(startedAt).toISOString(),
    previousSnapshotAgeMs,
    previousSnapshotBytes,
  }));

  clearPublicCatalogDtoCache();
  const sessions = await getPublicCatalogSessions(true, { hydrateSlots: false });
  let diskCacheBytes = null;
  let diskCacheMtime = null;
  let diskCacheMtimeMs = null;
  try {
    const diskStat = statSync(diskPath);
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
  console.log(JSON.stringify({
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
    diskCacheMtime: diskCacheMtime,
    diskCacheAgeMs: diskCacheMtime ? Math.max(0, Date.now() - Date.parse(diskCacheMtime)) : null,
    diskCacheBytes,
  }));
  if (!snapshotPublished) process.exitCode = 1;
}

main().catch((error) => {
  console.error(JSON.stringify({
    event: 'public_catalog_rebuild_attempt_result',
    runId,
    outcome: 'error',
    reason,
    startedAt: new Date(attemptStartedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    elapsedMs: Date.now() - attemptStartedAt,
    errorName: error instanceof Error ? error.name : 'UnknownError',
    errorCode: error && typeof error === 'object' && 'code' in error ? error.code : undefined,
  }));
  process.exitCode = 1;
});
