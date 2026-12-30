/**
 * Shared on-disk snapshot of public catalog DTO sessions (+ optional legacy indexes).
 * Lets API serve stale instantly while rebuild runs in Catalog Worker / child
 * (INC.504.4 / INC.504.5c: never block the API event loop on ~3k session rebuild).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { PublicSessionDto } from './types/public.js';
import type { CatalogOfferIdentity } from './catalog-offer-identity.js';
import type { SerializedTypedCityProjection } from './cityfirst-typed-projection.js';
import { resolveProjectRoot } from './project-root.js';

/** Serializable legacy indexes (session id pointers; hydrate to Maps in dto.js). */
export type PublicCatalogDiskIndexes = {
  destinationIndex: Record<string, string[]>;
  venueIndex: Record<string, string[]>;
  slugIndex: Record<string, string>;
  catalogFacets: unknown;
  typedCityV1?: SerializedTypedCityProjection;
  /** Experimental local physical sidecar descriptor; digest belongs to the native snapshot. */
  physicalCityV1?: { schemaVersion: 1; manifestSha256: string; sourceSessionsSha256: string; sourcePlacesSha256?: string };
};

export interface PublicCatalogDiskSnapshot {
  /** v3 also guarantees complete groupEventIds for backend filtering/hydration. */
  version: 1 | 2 | 3;
  builtAt: number;
  expiresAt: number;
  staleUntil: number;
  sessions: PublicSessionDto[];
  /** Private native snapshot metadata; do not include in public DTO rows or indexes. */
  commercialOffers?: CatalogOfferIdentity[];
  indexes?: PublicCatalogDiskIndexes;
  /** Byte length of previous good write (anomaly guard). */
  sessionsBytes?: number;
}

const PROJECT_ROOT = resolveProjectRoot(import.meta.url);

/** Default timer interval for Catalog Worker (systemd OnUnitActiveSec=8min). */
export const PUBLIC_CATALOG_WORKER_INTERVAL_MS = Math.max(
  60_000,
  Number(process.env.DAIBILET_CATALOG_WORKER_INTERVAL_MS || 8 * 60 * 1000),
);

/** P1 if disk builtAt older than this (default 2× worker interval). */
export const PUBLIC_CATALOG_STALE_ALERT_MS = Math.max(
  PUBLIC_CATALOG_WORKER_INTERVAL_MS,
  Number(process.env.DAIBILET_CATALOG_STALE_ALERT_MS || 2 * PUBLIC_CATALOG_WORKER_INTERVAL_MS),
);

export function resolvePublicCatalogDiskCachePath(moduleUrl: string | URL = import.meta.url): string {
  const fromEnv = String(process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE || '').trim();
  if (fromEnv) return fromEnv;
  return path.join(resolveProjectRoot(moduleUrl), 'var', 'cache', 'public-catalog-dto.json');
}

export function loadPublicCatalogDiskCache(): PublicCatalogDiskSnapshot | null {
  const filePath = resolvePublicCatalogDiskCachePath();
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return parsePublicCatalogDiskSnapshot(raw);
  } catch (error) {
    console.warn(
      `Public catalog disk cache read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/**
 * Async disk read for Main API Soft-SWR promote (INC.504.5c polish).
 * Prefer this on the API event loop - sync load is OK only in Catalog Worker.
 */
export async function loadPublicCatalogDiskCacheAsync(): Promise<PublicCatalogDiskSnapshot | null> {
  const loaded = await loadPublicCatalogDiskCacheWithStat(null);
  return loaded.status === 'loaded' ? loaded.snapshot : null;
}

/** Result of a stat-gated disk load (INC.504.5c / Codex stat-gate). */
export type PublicCatalogDiskStatLoad =
  | { status: 'missing' }
  | { status: 'unchanged'; mtimeMs: number }
  | { status: 'invalid'; mtimeMs: number }
  | { status: 'loaded'; mtimeMs: number; snapshot: PublicCatalogDiskSnapshot; timings?: CatalogSnapshotLoadTimings };

type CatalogSnapshotLoadTimings = {
  startedAtUtc: string;
  before: { rss: number; heapUsed: number };
  readMs: number;
  parseMs: number;
};

/**
 * Stat-gated async disk read for API Soft-SWR promote.
 * When knownMtimeMs matches file mtime, skips readFile + JSON.parse of the ~17MB snapshot
 * (v1 sessions-only and v2 sessions+indexes).
 */
export async function loadPublicCatalogDiskCacheWithStat(
  knownMtimeMs?: number | null,
  measure = false,
): Promise<PublicCatalogDiskStatLoad> {
  const filePath = resolvePublicCatalogDiskCachePath();
  try {
    const st = await fsp.stat(filePath);
    const mtimeMs = st.mtimeMs;
    if (
      knownMtimeMs != null &&
      Number.isFinite(knownMtimeMs) &&
      Math.abs(mtimeMs - knownMtimeMs) < 0.5
    ) {
      return { status: 'unchanged', mtimeMs };
    }
    const start = measure ? { startedAtUtc: new Date().toISOString(), before: process.memoryUsage(), tick: performance.now() } : null;
    const raw = await fsp.readFile(filePath, 'utf8');
    const readEnd = start ? performance.now() : 0;
    let snapshot: PublicCatalogDiskSnapshot | null;
    try {
      snapshot = parsePublicCatalogDiskSnapshot(raw);
    } catch (error) {
      console.warn(`Public catalog disk snapshot rejected: ${error instanceof Error ? error.name : 'parse error'}`);
      return { status: 'invalid', mtimeMs };
    }
    if (!snapshot) return { status: 'invalid', mtimeMs };
    if (!start) return { status: 'loaded', mtimeMs, snapshot };
    return {
      status: 'loaded', mtimeMs, snapshot,
      timings: {
        startedAtUtc: start.startedAtUtc,
        before: { rss: start.before.rss, heapUsed: start.before.heapUsed },
        readMs: readEnd - start.tick,
        parseMs: performance.now() - readEnd,
      },
    };
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: string }).code) : '';
    if (code === 'ENOENT') return { status: 'missing' };
    console.warn(
      `Public catalog disk cache stat-load failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { status: 'missing' };
  }
}

function parsePublicCatalogDiskSnapshot(raw: string): PublicCatalogDiskSnapshot | null {
  const parsed = JSON.parse(raw) as PublicCatalogDiskSnapshot;
  if ((parsed?.version !== 1 && parsed?.version !== 2 && parsed?.version !== 3) || !Array.isArray(parsed.sessions) || !parsed.builtAt) {
    return null;
  }
  return parsed;
}

/**
 * Atomic write with empty / anomaly guards (do not clobber a good cache).
 * Returns false when write was skipped.
 */
export function writePublicCatalogDiskCache(snapshot: PublicCatalogDiskSnapshot): boolean {
  const filePath = resolvePublicCatalogDiskCachePath();
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  if (!Array.isArray(snapshot.sessions) || snapshot.sessions.length === 0) {
    console.error(
      'CRITICAL P1: Public catalog disk write blocked - empty sessions (keeping previous cache)',
    );
    return false;
  }

  const previousLoadStartedAt = performance.now();
  const previousLoadCpuStartedAt = process.cpuUsage();
  const previousLoadMemoryStart = process.memoryUsage();
  const prev = loadPublicCatalogDiskCache();
  const previousLoadCpu = process.cpuUsage(previousLoadCpuStartedAt);
  const previousLoadMemoryEnd = process.memoryUsage();
  console.log(JSON.stringify({
    event: 'public_catalog_snapshot_write_stage',
    runId: process.env.DAIBILET_CATALOG_REBUILD_RUN_ID || null,
    stage: 'load_previous_snapshot',
    elapsedMs: Math.round(performance.now() - previousLoadStartedAt),
    cpuMs: Math.round((previousLoadCpu.user + previousLoadCpu.system) / 1000),
    memoryStartRssBytes: previousLoadMemoryStart.rss,
    memoryEndRssBytes: previousLoadMemoryEnd.rss,
    previousCatalogItemCount: prev?.sessions?.length || 0,
  }));
  if (prev?.sessions?.length) {
    const ratio = snapshot.sessions.length / prev.sessions.length;
    if (ratio < 0.5) {
      console.error(
        `CRITICAL P1: Public catalog disk write blocked - anomaly size ${snapshot.sessions.length} vs prev ${prev.sessions.length} (keeping previous cache)`,
      );
      return false;
    }
  }

  const sessionsBytesStartedAt = performance.now();
  const sessionsBytesCpuStartedAt = process.cpuUsage();
  const sessionsBytes = Buffer.byteLength(JSON.stringify(snapshot.sessions), 'utf8');
  const sessionsBytesCpu = process.cpuUsage(sessionsBytesCpuStartedAt);
  console.log(JSON.stringify({
    event: 'public_catalog_snapshot_write_stage',
    runId: process.env.DAIBILET_CATALOG_REBUILD_RUN_ID || null,
    stage: 'measure_sessions_json_bytes',
    elapsedMs: Math.round(performance.now() - sessionsBytesStartedAt),
    cpuMs: Math.round((sessionsBytesCpu.user + sessionsBytesCpu.system) / 1000),
    serializedBytes: sessionsBytes,
    memoryRssBytes: process.memoryUsage().rss,
  }));

  const payload: PublicCatalogDiskSnapshot = {
    ...snapshot,
    version: snapshot.version === 3 ? 3 : snapshot.indexes ? 2 : snapshot.version || 1,
    sessionsBytes,
  };

  // Atomic write: write tmp then rename so readers never see a partial JSON
  // (API Soft-SWR promote must not hit SyntaxError mid-write).
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    const serializeStartedAt = performance.now();
    const serializeCpuStartedAt = process.cpuUsage();
    const serializedPayload = JSON.stringify(payload);
    const serializeCpu = process.cpuUsage(serializeCpuStartedAt);
    console.log(JSON.stringify({
      event: 'public_catalog_snapshot_write_stage',
      runId: process.env.DAIBILET_CATALOG_REBUILD_RUN_ID || null,
      stage: 'serialize_snapshot_json',
      elapsedMs: Math.round(performance.now() - serializeStartedAt),
      cpuMs: Math.round((serializeCpu.user + serializeCpu.system) / 1000),
      serializedBytes: Buffer.byteLength(serializedPayload, 'utf8'),
      memoryRssBytes: process.memoryUsage().rss,
    }));

    const fileWriteStartedAt = performance.now();
    fs.writeFileSync(tmp, serializedPayload);
    console.log(JSON.stringify({
      event: 'public_catalog_snapshot_write_stage',
      runId: process.env.DAIBILET_CATALOG_REBUILD_RUN_ID || null,
      stage: 'write_temporary_file',
      elapsedMs: Math.round(performance.now() - fileWriteStartedAt),
      memoryRssBytes: process.memoryUsage().rss,
    }));

    const renameStartedAt = performance.now();
    fs.renameSync(tmp, filePath);
    console.log(JSON.stringify({
      event: 'public_catalog_snapshot_write_stage',
      runId: process.env.DAIBILET_CATALOG_REBUILD_RUN_ID || null,
      stage: 'atomic_rename',
      elapsedMs: Math.round(performance.now() - renameStartedAt),
      memoryRssBytes: process.memoryUsage().rss,
      result: 'ok',
    }));
    return true;
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    console.error(JSON.stringify({
      event: 'public_catalog_snapshot_write_stage',
      runId: process.env.DAIBILET_CATALOG_REBUILD_RUN_ID || null,
      stage: 'write_or_rename',
      outcome: 'error',
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorCode: error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : undefined,
      memoryRssBytes: process.memoryUsage().rss,
    }));
    console.warn(
      `Public catalog disk cache write failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}

export function resolveCatalogRebuildMode(): 'inline' | 'child' | 'off' {
  const raw = String(process.env.DAIBILET_CATALOG_REBUILD_MODE || '').trim().toLowerCase();
  if (raw === 'inline' || raw === 'child' || raw === 'off') return raw;
  // Next public process: never run heavy rebuild on the request event loop.
  if (process.env.DAIBILET_WEB_PORT || process.env.NEXT_RUNTIME) return 'child';
  return 'inline';
}

export function resolveCatalogRebuildLockPath(): string {
  const fromEnv = String(process.env.DAIBILET_CATALOG_REBUILD_LOCK || '').trim();
  if (fromEnv) return fromEnv;
  // Scope the lock to the snapshot path so independent environments do not
  // block each other, while every producer of the same snapshot shares a lock.
  return `${resolvePublicCatalogDiskCachePath()}.lock`;
}

export function resolveCatalogRebuildScriptPath(): string {
  return path.join(PROJECT_ROOT, 'scripts', 'rebuild-public-catalog-dto-cache.mjs');
}

/** Journal P1 when disk catalog is older than 2× worker interval (rate-limited).
 * Uses file mtime only - never sync-parses the 17MB JSON on health. */
let lastCatalogStalenessLogAt = 0;

export function logCatalogDiskStalenessIfNeeded(now = Date.now()): void {
  if (now - lastCatalogStalenessLogAt < 5 * 60_000 && lastCatalogStalenessLogAt > 0) return;
  const filePath = resolvePublicCatalogDiskCachePath();
  try {
    if (!fs.existsSync(filePath)) {
      lastCatalogStalenessLogAt = now;
      console.error('CRITICAL P1: catalog disk staleness - missing public-catalog-dto.json');
      return;
    }
    const age = now - fs.statSync(filePath).mtimeMs;
    if (age > PUBLIC_CATALOG_STALE_ALERT_MS) {
      lastCatalogStalenessLogAt = now;
      console.error(
        `CRITICAL P1: catalog disk staleness ageMs=${Math.round(age)} mtimeThresholdMs=${PUBLIC_CATALOG_STALE_ALERT_MS}`,
      );
    }
  } catch (error) {
    lastCatalogStalenessLogAt = now;
    console.error(
      `CRITICAL P1: catalog disk staleness check failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
