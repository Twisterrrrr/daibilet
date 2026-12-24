/**
 * DAIBILET Lite (Events read path): generation store.
 *
 * Pure filesystem layer: no env flags, no server wiring, no production switch.
 *
 * Layout:
 *   <dir>/pointer.json                              { version, current, previous }
 *   <dir>/generations/gen-<seq>-<sha16>/manifest.json
 *   <dir>/generations/gen-<seq>-<sha16>/facets.json
 *   <dir>/generations/gen-<seq>-<sha16>/cities/c-<n>.json
 *
 * Publication: payload is written into a temporary directory with fsync, read
 * back and verified (shape + sha256 of every file), renamed to its immutable
 * name, then `pointer.json` is replaced atomically (tmp + fsync + rename) and
 * re-read to confirm adoption. The previously active generation is kept as
 * `previous` for rollback; only two generations are ever addressable.
 *
 * Reader: a generation is usable only while its lease covers `now`, its manifest
 * digest matches and every document digest matches its manifest entry. When the
 * current generation is not usable the store tries `previous`; when neither is
 * usable the caller stays on the R2 read path (fail-closed, no partial data).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  LITE_EVENTS_CITY_SCHEMA,
  LITE_EVENTS_FACETS_SCHEMA,
  LITE_EVENTS_MANIFEST_SCHEMA,
  isLiteGenerationRef,
  liteEventsSha256,
  type LiteCityDocument,
  type LiteEventsManifest,
  type LiteFacetsDocument,
  type LiteGenerationRef,
  type LitePointer,
  type LiteRetiredGeneration,
} from './lite-events-types.js';

export const LITE_EVENTS_POINTER_FILE = 'pointer.json';
export const LITE_EVENTS_GENERATIONS_DIR = 'generations';
export const LITE_EVENTS_LOCK_FILE = 'publisher.lock';
/**
 * Durable high-water mark of published sequences, kept next to the pointer so a
 * corrupt pointer cannot bring the sequence counter back to 1.
 */
export const LITE_EVENTS_WATERMARK_FILE = 'watermark.json';

const MAX_POINTER_BYTES = 256 * 1024;
const MAX_WATERMARK_BYTES = 4 * 1024;
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const MAX_CITY_DOC_BYTES = 32 * 1024 * 1024;
const MAX_FACETS_DOC_BYTES = 64 * 1024 * 1024;
const DEFAULT_LOCK_STALE_MS = 10 * 60 * 1000;
/** Superseded generations are kept this long after the pointer moved past them. */
const DEFAULT_PRUNE_GRACE_MS = 10 * 60 * 1000;
/**
 * How old the R2 snapshot behind a generation may be. A lease can be renewed by
 * republishing the same snapshot; this bound cannot, so stale catalog data cannot
 * be served as fresh by extending `validFrom`/`validUntil`.
 */
export const DEFAULT_MAX_SOURCE_AGE_MS = 60 * 60 * 1000;
/** Hard cap on retired pointer entries, so a fast publisher cannot grow the pointer without bound. */
const MAX_RETIRED_ENTRIES = 64;
/**
 * Tolerated clock skew between the snapshot producer, the publisher and the
 * reader. It bounds how far `sourceBuiltAt`, `builtAt` and the lease may sit in
 * the future: a timestamp ahead of the clock is not freshness, and a generation
 * whose timestamps are further ahead than this is treated as invalid (fail-closed).
 */
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const GENERATION_DIR_RE = /^gen-\d+-[a-f0-9]{16}$/;

export type LiteEventsGenerationErrorCode =
  | 'invalid_payload'
  | 'invalid_manifest'
  | 'invalid_lease'
  | 'invalid_sequence'
  | 'publisher_busy'
  | 'pointer_corrupt'
  | 'sequence_not_newer'
  | 'validation_failed'
  | 'adopt_verify_failed'
  | 'document_corrupt';

export class LiteEventsGenerationError extends Error {
  readonly code: LiteEventsGenerationErrorCode;

  constructor(code: LiteEventsGenerationErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'LiteEventsGenerationError';
    this.code = code;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function liteEventsGenerationDirName(sequence: number, manifestSha256: string): string {
  return `gen-${sequence}-${manifestSha256.slice(0, 16)}`;
}

export function liteEventsGenerationPath(dir: string, ref: Pick<LiteGenerationRef, 'sequence' | 'manifestSha256'>): string {
  return path.join(dir, LITE_EVENTS_GENERATIONS_DIR, liteEventsGenerationDirName(ref.sequence, ref.manifestSha256));
}

function pointerPath(dir: string): string {
  return path.join(dir, LITE_EVENTS_POINTER_FILE);
}

function readFileBounded(file: string, maxBytes: number): Buffer | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile() || stat.size > maxBytes) {
    throw new LiteEventsGenerationError('validation_failed', `refusing to read ${path.basename(file)} (${stat.size} bytes)`);
  }
  return fs.readFileSync(file);
}

export type LitePointerRead =
  | { status: 'ok'; pointer: LitePointer }
  | { status: 'missing' }
  | { status: 'corrupt' };

function isRetiredEntry(value: unknown): value is LiteRetiredGeneration {
  if (!isPlainObject(value)) return false;
  if (!isLiteGenerationRef(value.ref)) return false;
  return typeof value.retiredAt === 'number' && Number.isFinite(value.retiredAt) && value.retiredAt > 0;
}

/** Highest sequence referenced by any pointer slot. */
export function pointerSequenceCeiling(pointer: {
  current: LiteGenerationRef | null;
  previous: LiteGenerationRef | null;
  retired: LiteRetiredGeneration[];
}): number {
  let max = 0;
  for (const ref of [pointer.current, pointer.previous]) {
    if (ref && ref.sequence > max) max = ref.sequence;
  }
  for (const entry of pointer.retired) {
    if (entry.ref.sequence > max) max = entry.ref.sequence;
  }
  return max;
}

export function readLiteEventsPointerState(dir: string): LitePointerRead {
  let raw: Buffer | null;
  try {
    raw = readFileBounded(pointerPath(dir), MAX_POINTER_BYTES);
  } catch {
    return { status: 'corrupt' };
  }
  if (!raw) return { status: 'missing' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    return { status: 'corrupt' };
  }
  if (!isPlainObject(parsed) || parsed.version !== 3) return { status: 'corrupt' };
  const current = parsed.current ?? null;
  const previous = parsed.previous ?? null;
  if (current !== null && !isLiteGenerationRef(current)) return { status: 'corrupt' };
  if (previous !== null && !isLiteGenerationRef(previous)) return { status: 'corrupt' };
  const retiredRaw = parsed.retired ?? [];
  if (!Array.isArray(retiredRaw) || !retiredRaw.every(isRetiredEntry)) return { status: 'corrupt' };
  const retired = retiredRaw as LiteRetiredGeneration[];
  const watermark = parsed.watermark;
  if (typeof watermark !== 'number' || !Number.isSafeInteger(watermark) || watermark < 0) {
    return { status: 'corrupt' };
  }
  const ceiling = pointerSequenceCeiling({
    current: current as LiteGenerationRef | null,
    previous: previous as LiteGenerationRef | null,
    retired,
  });
  if (watermark < ceiling) return { status: 'corrupt' };
  return {
    status: 'ok',
    pointer: {
      version: 3,
      current: current as LiteGenerationRef | null,
      previous: previous as LiteGenerationRef | null,
      retired,
      watermark,
    },
  };
}

/** Convenience read for CLIs/tests: a corrupt pointer reads as `null`. */
export function readLiteEventsPointer(dir: string): LitePointer | null {
  const state = readLiteEventsPointerState(dir);
  return state.status === 'ok' ? state.pointer : null;
}

function writeFileAtomic(file: string, body: string | Buffer): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, body);
    fs.fsyncSync(fd);
  } catch (error) {
    fs.closeSync(fd);
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw error;
  }
  fs.closeSync(fd);
  fs.renameSync(tmp, file);
}


function isSafeRelativeFile(file: unknown): file is string {
  return typeof file === 'string' && file.length > 0 && file.length <= 200 && !file.includes('\\') && !file.startsWith('/') && !file.split('/').includes('..');
}

function validateFileRef(value: unknown, label: string): void {
  if (!isPlainObject(value)) throw new LiteEventsGenerationError('invalid_manifest', `${label} must be an object`);
  if (!isSafeRelativeFile(value.file)) throw new LiteEventsGenerationError('invalid_manifest', `${label}.file is unsafe`);
  if (typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) {
    throw new LiteEventsGenerationError('invalid_manifest', `${label}.sha256 must be a sha256 hex digest`);
  }
  if (!isPositiveInt(value.bytes)) throw new LiteEventsGenerationError('invalid_manifest', `${label}.bytes must be a positive integer`);
}

export function validateLiteEventsManifest(value: unknown): LiteEventsManifest {
  if (!isPlainObject(value)) throw new LiteEventsGenerationError('invalid_manifest', 'manifest must be an object');
  if (value.schema !== LITE_EVENTS_MANIFEST_SCHEMA) {
    throw new LiteEventsGenerationError('invalid_manifest', `unsupported schema ${String(value.schema)}`);
  }
  if (!isPositiveInt(value.sequence)) throw new LiteEventsGenerationError('invalid_sequence', 'sequence must be a positive integer');
  if (typeof value.sourceBuiltAt !== 'number' || !Number.isFinite(value.sourceBuiltAt) || value.sourceBuiltAt <= 0) {
    throw new LiteEventsGenerationError('invalid_manifest', 'sourceBuiltAt must be a positive epoch ms');
  }
  if (typeof value.builtAt !== 'number' || !Number.isFinite(value.builtAt) || value.builtAt <= 0) {
    throw new LiteEventsGenerationError('invalid_manifest', 'builtAt must be a positive epoch ms');
  }
  if (value.sourceBuiltAt > value.builtAt + MAX_CLOCK_SKEW_MS) {
    throw new LiteEventsGenerationError('invalid_manifest', 'sourceBuiltAt must not be in the future of builtAt');
  }
  if (
    typeof value.validFrom !== 'number' ||
    typeof value.validUntil !== 'number' ||
    !Number.isFinite(value.validFrom) ||
    !Number.isFinite(value.validUntil) ||
    value.validUntil <= value.validFrom
  ) {
    throw new LiteEventsGenerationError('invalid_lease', 'lease must satisfy validUntil > validFrom');
  }
  validateFileRef(value.facets, 'facets');
  if (typeof (value.facets as { events?: unknown }).events !== 'number') {
    throw new LiteEventsGenerationError('invalid_manifest', 'facets.events must be a number');
  }
  if (!isPlainObject(value.cities) || !Object.keys(value.cities).length) {
    throw new LiteEventsGenerationError('invalid_manifest', 'cities must be a non-empty map');
  }
  for (const [key, entry] of Object.entries(value.cities)) {
    validateFileRef(entry, `cities[${key}]`);
    if (typeof (entry as { events?: unknown }).events !== 'number') {
      throw new LiteEventsGenerationError('invalid_manifest', `cities[${key}].events must be a number`);
    }
  }
  return value as unknown as LiteEventsManifest;
}

function readManifestForRef(dir: string, ref: LiteGenerationRef): { status: 'ok'; manifest: LiteEventsManifest } | { status: 'corrupt' } {
  let raw: Buffer | null;
  try {
    raw = readFileBounded(path.join(liteEventsGenerationPath(dir, ref), 'manifest.json'), MAX_MANIFEST_BYTES);
  } catch {
    return { status: 'corrupt' };
  }
  if (!raw) return { status: 'corrupt' };
  if (liteEventsSha256(raw) !== ref.manifestSha256) return { status: 'corrupt' };
  try {
    const manifest = validateLiteEventsManifest(JSON.parse(raw.toString('utf8')));
    if (manifest.sequence !== ref.sequence) return { status: 'corrupt' };
    if (manifest.sourceBuiltAt !== ref.sourceBuiltAt) return { status: 'corrupt' };
    if (manifest.validFrom !== ref.validFrom || manifest.validUntil !== ref.validUntil) return { status: 'corrupt' };
    return { status: 'ok', manifest };
  } catch {
    return { status: 'corrupt' };
  }
}

/**
 * Whether a generation may be served at `now`:
 *  - its lease covers `now`;
 *  - its source snapshot is younger than `maxSourceAgeMs`;
 *  - its timestamps are not in the future beyond {@link MAX_CLOCK_SKEW_MS}.
 *
 * Shared by the direct resolver and by the store's cache-hit fast path, so an
 * already cached generation cannot outlive its source age while the lease is
 * still running.
 */
export function isLiteGenerationServable(
  ref: Pick<LiteGenerationRef, 'validFrom' | 'validUntil' | 'sourceBuiltAt' | 'builtAt'>,
  now: number,
  maxSourceAgeMs: number = DEFAULT_MAX_SOURCE_AGE_MS,
  maxClockSkewMs: number = MAX_CLOCK_SKEW_MS,
): boolean {
  if (now < ref.validFrom || now >= ref.validUntil) return false;
  if (ref.sourceBuiltAt > now + maxClockSkewMs || ref.builtAt > now + maxClockSkewMs) return false;
  return now - ref.sourceBuiltAt <= maxSourceAgeMs;
}

export type LiteWatermarkRead =
  | { status: 'ok'; watermark: number }
  | { status: 'missing' }
  | { status: 'corrupt' };

function watermarkPath(dir: string): string {
  return path.join(dir, LITE_EVENTS_WATERMARK_FILE);
}

/** Durable sequence high-water mark written by the publisher next to the pointer. */
export function readLiteEventsWatermarkState(dir: string): LiteWatermarkRead {
  let raw: Buffer | null;
  try {
    raw = readFileBounded(watermarkPath(dir), MAX_WATERMARK_BYTES);
  } catch {
    return { status: 'corrupt' };
  }
  if (!raw) return { status: 'missing' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    return { status: 'corrupt' };
  }
  if (!isPlainObject(parsed) || parsed.version !== 1) return { status: 'corrupt' };
  const watermark = parsed.watermark;
  if (typeof watermark !== 'number' || !Number.isSafeInteger(watermark) || watermark < 0) {
    return { status: 'corrupt' };
  }
  return { status: 'ok', watermark };
}

function writeWatermark(dir: string, watermark: number): void {
  writeFileAtomic(watermarkPath(dir), `${JSON.stringify({ version: 1, watermark })}\n`);
}

/** Highest sequence that exists in the generations directory (a second watermark source). */
export function generationsDirWatermark(dir: string): number {
  let entries: string[];
  try {
    entries = fs.readdirSync(path.join(dir, LITE_EVENTS_GENERATIONS_DIR));
  } catch {
    return 0;
  }
  let max = 0;
  for (const name of entries) {
    if (!GENERATION_DIR_RE.test(name)) continue;
    const sequence = Number(name.slice('gen-'.length, name.lastIndexOf('-')));
    if (Number.isSafeInteger(sequence) && sequence > max) max = sequence;
  }
  return max;
}

/**
 * The sequence watermark used by the publisher. It is the maximum over every
 * source that may know about a published generation: the durable watermark file,
 * the pointer slots and the generation directories on disk. Without the file and
 * without any generation directory the watermark cannot be trusted.
 */
export function resolveLiteEventsWatermark(
  dir: string,
  pointer: LitePointer | null,
): { watermark: number; reliable: boolean } {
  const file = readLiteEventsWatermarkState(dir);
  const fromPointer = pointer
    ? Math.max(
        pointer.watermark,
        pointerSequenceCeiling({
          current: pointer.current,
          previous: pointer.previous,
          retired: pointer.retired,
        }),
      )
    : 0;
  const fromDisk = generationsDirWatermark(dir);
  const watermark = Math.max(file.status === 'ok' ? file.watermark : 0, fromPointer, fromDisk);
  return { watermark, reliable: file.status === 'ok' || fromDisk > 0 };
}

export type LiteGenerationResolution =
  | { status: 'ok'; source: 'current' | 'previous'; ref: LiteGenerationRef; manifest: LiteEventsManifest }
  | { status: 'missing' }
  | { status: 'corrupt' }
  | { status: 'expired' }
  | { status: 'stale' };

export interface ResolveLiteGenerationOptions {
  /** Maximum age of the R2 snapshot behind a generation (default {@link DEFAULT_MAX_SOURCE_AGE_MS}). */
  maxSourceAgeMs?: number;
}

/**
 * Resolve the generation a reader should serve now (current, else previous).
 *
 * A generation is usable only while its lease covers `now` **and** its source
 * snapshot is not older than `maxSourceAgeMs`: republishing an old snapshot with a
 * fresh lease therefore does not make it servable (`status: 'stale'`).
 */
export function resolveLiteEventsGeneration(
  dir: string,
  now = Date.now(),
  options: ResolveLiteGenerationOptions = {},
): LiteGenerationResolution {
  const maxSourceAgeMs = Math.max(1, options.maxSourceAgeMs ?? DEFAULT_MAX_SOURCE_AGE_MS);
  const state = readLiteEventsPointerState(dir);
  if (state.status === 'missing') return { status: 'missing' };
  if (state.status === 'corrupt') return { status: 'corrupt' };
  const { pointer } = state;
  if (!pointer.current && !pointer.previous) return { status: 'missing' };
  let sawExpired = false;
  let sawStale = false;
  let sawFuture = false;
  const candidates: Array<['current' | 'previous', LiteGenerationRef | null]> = [
    ['current', pointer.current],
    ['previous', pointer.previous],
  ];
  for (const [source, ref] of candidates) {
    if (!ref) continue;
    const loaded = readManifestForRef(dir, ref);
    if (loaded.status !== 'ok') continue;
    // A timestamp ahead of the reader clock is not freshness: a generation whose
    // `builtAt`/`sourceBuiltAt` sit in the future (beyond the allowed skew) is
    // invalid, otherwise a future-dated snapshot would never age.
    if (ref.sourceBuiltAt > now + MAX_CLOCK_SKEW_MS || ref.builtAt > now + MAX_CLOCK_SKEW_MS) {
      sawFuture = true;
      continue;
    }
    if (now < ref.validFrom || now >= ref.validUntil) {
      sawExpired = true;
      continue;
    }
    if (now - ref.sourceBuiltAt > maxSourceAgeMs) {
      sawStale = true;
      continue;
    }
    return { status: 'ok', source, ref, manifest: loaded.manifest };
  }
  if (sawFuture) return { status: 'corrupt' };
  if (sawExpired) return { status: 'expired' };
  if (sawStale) return { status: 'stale' };
  return { status: 'corrupt' };
}

function writePointer(dir: string, pointer: LitePointer): void {
  writeFileAtomic(pointerPath(dir), `${JSON.stringify(pointer)}\n`);
}

interface PublisherLock {
  release(): void;
}

function readTextFile(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Exclusive `publisher.lock` (O_EXCL create).
 *
 * A stale lock (older than `staleMs`) is reclaimed by renaming it aside, so only
 * one reclaimer can win the rename; the renamed file is compared with what was
 * observed before the rename, and a lock that turned out to be fresh is put back
 * instead of being deleted. Ownership is verified after acquiring and again
 * before releasing, so a publisher never publishes on a lock that was taken over
 * and never deletes a lock it no longer owns.
 */
function acquirePublisherLock(dir: string, staleMs: number): PublisherLock {
  fs.mkdirSync(dir, { recursive: true });
  const lockPath = path.join(dir, LITE_EVENTS_LOCK_FILE);
  const nonce = randomUUID();
  const payload = JSON.stringify({ pid: process.pid, at: Date.now(), nonce });
  const acquire = (): PublisherLock => {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, payload);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (readTextFile(lockPath) !== payload) {
      throw new LiteEventsGenerationError('publisher_busy', 'publisher.lock was replaced while acquiring');
    }
    return {
      release() {
        try {
          // Never delete a lock that was reclaimed and handed to another publisher.
          if (readTextFile(lockPath) !== payload) return;
          fs.unlinkSync(lockPath);
        } catch {
          /* ignore */
        }
      },
    };
  };
  try {
    return acquire();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }

  let observed: string | null = null;
  try {
    if (Date.now() - fs.statSync(lockPath).mtimeMs <= staleMs) {
      throw new LiteEventsGenerationError('publisher_busy', 'publisher.lock is held by another publisher');
    }
    observed = fs.readFileSync(lockPath, 'utf8');
  } catch (error) {
    if (error instanceof LiteEventsGenerationError) throw error;
    // The lock vanished between create and stat: one more attempt below.
    observed = null;
  }

  if (observed !== null) {
    const aside = `${lockPath}.stale.${process.pid}.${randomUUID()}`;
    try {
      // Atomic: exactly one reclaimer can move the lock away.
      fs.renameSync(lockPath, aside);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const moved = readTextFile(aside);
    if (moved !== null) {
      if (moved !== observed) {
        // The lock was refreshed/replaced between stat and rename: hand it back.
        try {
          if (!fs.existsSync(lockPath)) fs.renameSync(aside, lockPath);
          else fs.rmSync(aside, { force: true });
        } catch {
          /* ignore */
        }
        throw new LiteEventsGenerationError('publisher_busy', 'publisher.lock changed while reclaiming');
      }
      try {
        fs.rmSync(aside, { force: true });
      } catch {
        /* ignore */
      }
    }
  }

  try {
    return acquire();
  } catch {
    throw new LiteEventsGenerationError('publisher_busy', 'publisher.lock was taken concurrently');
  }
}


export interface PublishLiteEventsGenerationInput {
  manifest: LiteEventsManifest;
  /** Relative path -> UTF-8 JSON payload; must cover `facets.file` and every `cities[].file`. */
  files: Map<string, string | Buffer>;
  /** When set, the lease becomes [now, now + leaseMs). */
  leaseMs?: number;
  now?: number;
  /** Explicit recovery: lets a publication replace an unreadable pointer (no previous kept). */
  recover?: boolean;
  lockStaleMs?: number;
  /** Generations dropped from the pointer younger than this are kept (readers may still use them). */
  pruneGraceMs?: number;
  /** Rejects a publication whose source snapshot is older than this (default {@link DEFAULT_MAX_SOURCE_AGE_MS}). */
  maxSourceAgeMs?: number;
}

export interface PublishLiteEventsGenerationResult {
  ref: LiteGenerationRef;
  pointer: LitePointer;
  /** Superseded generation/temporary directories removed after the pointer swap. */
  pruned: string[];
}

export interface PruneLiteEventsResult {
  removed: string[];
  kept: string[];
  /** Retired entries dropped from the pointer (their directories are gone or never existed). */
  retiredEntriesRemoved: number;
  /** Pointer with the retired list already filtered to entries still inside the grace window. */
  pointer: LitePointer;
}

/**
 * Remove generation directories the pointer no longer serves, plus abandoned
 * `.tmp-*` directories from crashed publishers.
 *
 * The grace window is measured from the moment a generation was **dropped from the
 * pointer** (`retired[].retiredAt` written by the publisher), not from the
 * directory mtime: a generation built 40 minutes ago and replaced one second ago
 * must survive long enough for a reader that resolved the previous pointer to
 * finish loading its documents. A directory that is not reachable and not tracked
 * as retired (crash leftovers) is removed once its mtime is older than the window.
 * Anything that is not a generation or a temporary directory is left alone, and a
 * failed removal never fails a publish.
 */
export function pruneLiteEventsGenerations(
  dir: string,
  pointer: LitePointer,
  options: { now?: number; graceMs?: number } = {},
): PruneLiteEventsResult {
  const now = options.now ?? Date.now();
  const graceMs = Math.max(0, options.graceMs ?? DEFAULT_PRUNE_GRACE_MS);
  const root = path.join(dir, LITE_EVENTS_GENERATIONS_DIR);
  const removed: string[] = [];
  const kept: string[] = [];
  const reachable = new Set<string>();
  for (const ref of [pointer.current, pointer.previous]) {
    if (ref) reachable.add(liteEventsGenerationDirName(ref.sequence, ref.manifestSha256));
  }

  // 1. Serve the grace window for retired generations; drop those past it.
  const retiredKept: LiteRetiredGeneration[] = [];
  let retiredEntriesRemoved = 0;
  for (const entry of pointer.retired) {
    const name = liteEventsGenerationDirName(entry.ref.sequence, entry.ref.manifestSha256);
    if (reachable.has(name)) {
      retiredEntriesRemoved += 1;
      continue;
    }
    if (now - entry.retiredAt < graceMs) {
      retiredKept.push(entry);
      continue;
    }
    try {
      fs.rmSync(path.join(root, name), { recursive: true, force: true });
      removed.push(name);
      retiredEntriesRemoved += 1;
    } catch {
      // Could not remove it now: keep the retired entry so the next publish retries
      // instead of leaving an untracked directory behind.
      retiredKept.push(entry);
    }
  }
  if (retiredKept.length > MAX_RETIRED_ENTRIES) {
    retiredKept.splice(0, retiredKept.length - MAX_RETIRED_ENTRIES);
  }
  const retiredNames = new Set(
    retiredKept.map((entry) => liteEventsGenerationDirName(entry.ref.sequence, entry.ref.manifestSha256)),
  );

  // 2. Remove unreachable, untracked directories (crash leftovers) and abandoned temp dirs.
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    const isGeneration = GENERATION_DIR_RE.test(name);
    const isTemporary = name.startsWith('.tmp-');
    if (!isGeneration && !isTemporary) continue;
    if (isGeneration && (reachable.has(name) || retiredNames.has(name))) {
      kept.push(name);
      continue;
    }
    try {
      const stat = fs.statSync(path.join(root, name));
      if (now - stat.mtimeMs < graceMs) {
        kept.push(name);
        continue;
      }
      fs.rmSync(path.join(root, name), { recursive: true, force: true });
      removed.push(name);
    } catch {
      kept.push(name);
    }
  }
  const nextPointer: LitePointer = { ...pointer, retired: retiredKept };
  return { removed, kept, retiredEntriesRemoved, pointer: nextPointer };
}

function parsePayloadDocument(file: string, body: string | Buffer): unknown {
  try {
    return JSON.parse(typeof body === 'string' ? body : body.toString('utf8'));
  } catch (error) {
    throw new LiteEventsGenerationError('invalid_payload', `${file} is not valid JSON: ${(error as Error).message}`);
  }
}

function findCityEvents(manifest: LiteEventsManifest, file: string): number | null {
  for (const entry of Object.values(manifest.cities)) {
    if (entry.file === file) return entry.events;
  }
  return null;
}

/**
 * Reject a payload that would only fail at read time: the document must parse as
 * JSON, carry the expected schema and hold exactly the row count the manifest
 * declares. Without this a producer bug publishes a generation whose every request
 * dies on a reader-side parse error.
 */
function validatePayloadDocument(file: string, body: string | Buffer, manifest: LiteEventsManifest): void {
  const parsed = parsePayloadDocument(file, body);
  if (!isPlainObject(parsed) || !Array.isArray(parsed.rows)) {
    throw new LiteEventsGenerationError('invalid_payload', `${file} is not a generation document`);
  }
  const isFacets = file === manifest.facets.file;
  const expectedSchema = isFacets ? LITE_EVENTS_FACETS_SCHEMA : LITE_EVENTS_CITY_SCHEMA;
  if (parsed.schema !== expectedSchema) {
    throw new LiteEventsGenerationError('invalid_payload', `${file} schema ${String(parsed.schema)} is not ${expectedSchema}`);
  }
  // The document must belong to *this* generation: a payload built for another
  // sequence (or build time) is a different generation, whatever its digest says.
  const documentGeneration = parsed.generation;
  if (!isPlainObject(documentGeneration)) {
    throw new LiteEventsGenerationError('invalid_payload', `${file} has no generation block`);
  }
  if (documentGeneration.sequence !== manifest.sequence || documentGeneration.builtAt !== manifest.builtAt) {
    throw new LiteEventsGenerationError(
      'invalid_payload',
      `${file} belongs to generation ${String(documentGeneration.sequence)}@${String(documentGeneration.builtAt)}, manifest declares ${manifest.sequence}@${manifest.builtAt}`,
    );
  }
  const declared = isFacets ? manifest.facets.events : findCityEvents(manifest, file);
  if (declared === null) {
    throw new LiteEventsGenerationError('invalid_payload', `${file} is not referenced by the manifest`);
  }
  if (parsed.rows.length !== declared) {
    throw new LiteEventsGenerationError('invalid_payload', `${file} holds ${parsed.rows.length} rows, manifest declares ${declared}`);
  }
}

/**
 * Verify every document a generation references: digest, JSON, schema, row count
 * and generation identity. Rollback uses it so a target generation that cannot
 * serve (broken city JSON, mismatched digest) never takes the pointer; it is also
 * useful as a maintenance check (`lite-events:verify`).
 */
export function verifyGenerationDocuments(
  dir: string,
  ref: LiteGenerationRef,
  manifest: LiteEventsManifest,
): void {
  const root = liteEventsGenerationPath(dir, ref);
  const files = new Map<string, string>([[manifest.facets.file, manifest.facets.sha256]]);
  for (const entry of Object.values(manifest.cities)) files.set(entry.file, entry.sha256);
  for (const [file, expectedSha] of files) {
    const full = path.join(root, file);
    let raw: Buffer;
    try {
      raw = fs.readFileSync(full);
    } catch (error) {
      throw new LiteEventsGenerationError('validation_failed', `${file} is unreadable: ${(error as Error).message}`);
    }
    if (liteEventsSha256(raw) !== expectedSha) {
      throw new LiteEventsGenerationError('validation_failed', `sha256 mismatch for ${file}`);
    }
    try {
      validatePayloadDocument(file, raw, manifest);
    } catch (error) {
      throw new LiteEventsGenerationError(
        'validation_failed',
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}

export function publishLiteEventsGeneration(
  dir: string,
  input: PublishLiteEventsGenerationInput,
): PublishLiteEventsGenerationResult {
  const now = input.now ?? Date.now();
  const candidate = structuredClone(input.manifest) as LiteEventsManifest;
  if (input.leaseMs != null) {
    if (!Number.isFinite(input.leaseMs) || input.leaseMs <= 0) {
      throw new LiteEventsGenerationError('invalid_lease', 'leaseMs must be positive');
    }
    candidate.validFrom = now;
    candidate.validUntil = now + Math.trunc(input.leaseMs);
  }
  const manifest = validateLiteEventsManifest(candidate);
  if (input.leaseMs == null && (manifest.validFrom > now || manifest.validUntil <= now)) {
    throw new LiteEventsGenerationError('invalid_lease', 'lease must cover now');
  }
  // Temporal consistency: a timestamp ahead of the publisher clock is not a valid
  // generation. Without this bound a future-dated snapshot would never age out
  // (`now - sourceBuiltAt` stays negative), so its freshness would be unbounded.
  if (manifest.sourceBuiltAt > now + MAX_CLOCK_SKEW_MS) {
    throw new LiteEventsGenerationError(
      'invalid_manifest',
      `sourceBuiltAt is ${Math.round((manifest.sourceBuiltAt - now) / 1000)} s in the future (skew limit ${Math.round(MAX_CLOCK_SKEW_MS / 1000)} s)`,
    );
  }
  if (manifest.builtAt > now + MAX_CLOCK_SKEW_MS) {
    throw new LiteEventsGenerationError(
      'invalid_manifest',
      `builtAt is ${Math.round((manifest.builtAt - now) / 1000)} s in the future (skew limit ${Math.round(MAX_CLOCK_SKEW_MS / 1000)} s)`,
    );
  }
  // A fresh lease does not make an old snapshot fresh: the source age is bounded
  // independently of validFrom/validUntil.
  const maxSourceAgeMs = Math.max(1, input.maxSourceAgeMs ?? DEFAULT_MAX_SOURCE_AGE_MS);
  if (now - manifest.sourceBuiltAt > maxSourceAgeMs) {
    throw new LiteEventsGenerationError(
      'invalid_manifest',
      `source snapshot is ${Math.round((now - manifest.sourceBuiltAt) / 1000)} s old (limit ${Math.round(maxSourceAgeMs / 1000)} s)`,
    );
  }

  const shaByFile = new Map<string, string>([[manifest.facets.file, manifest.facets.sha256]]);
  for (const entry of Object.values(manifest.cities)) shaByFile.set(entry.file, entry.sha256);
  for (const [file, expected] of shaByFile) {
    const body = input.files.get(file);
    if (body === undefined) throw new LiteEventsGenerationError('invalid_payload', `missing file ${file}`);
    const digest = liteEventsSha256(typeof body === 'string' ? Buffer.from(body, 'utf8') : body);
    if (digest !== expected) throw new LiteEventsGenerationError('validation_failed', `sha256 mismatch for ${file}`);
    validatePayloadDocument(file, body, manifest);
  }

  const lock = acquirePublisherLock(dir, input.lockStaleMs ?? DEFAULT_LOCK_STALE_MS);
  try {
    const pointerState = readLiteEventsPointerState(dir);
    if (pointerState.status === 'corrupt' && !input.recover) {
      throw new LiteEventsGenerationError('pointer_corrupt', 'pointer.json is unreadable; pass recover to replace it');
    }
    const previousPointer: LitePointer | null = pointerState.status === 'ok' ? pointerState.pointer : null;
    // Monotonic watermark: a rollback lowers `current` but must never free the
    // rolled-back sequence for republication with different content. The pointer is
    // only one of the sources: the durable watermark file and the generation
    // directories survive a corrupt or missing pointer.
    const resolvedWatermark = resolveLiteEventsWatermark(dir, previousPointer);
    if (pointerState.status === 'corrupt' && !resolvedWatermark.reliable) {
      // Recovery with no trustworthy watermark would restart the sequence counter
      // and let a rolled-back or already-published sequence be reused.
      throw new LiteEventsGenerationError(
        'pointer_corrupt',
        'pointer.json is unreadable and the sequence watermark cannot be recovered; refusing to recover',
      );
    }
    const watermark = resolvedWatermark.watermark;
    if (manifest.sequence <= watermark) {
      throw new LiteEventsGenerationError('sequence_not_newer', `sequence ${manifest.sequence} is not newer than ${watermark}`);
    }
    const generationsRoot = path.join(dir, LITE_EVENTS_GENERATIONS_DIR);
    fs.mkdirSync(generationsRoot, { recursive: true });
    const tmpDir = path.join(generationsRoot, `.tmp-${manifest.sequence}-${randomUUID()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      for (const [file, body] of input.files) {
        if (!isSafeRelativeFile(file)) throw new LiteEventsGenerationError('invalid_payload', `unsafe file path ${file}`);
        writeFileDurable(path.join(tmpDir, file), body);
      }
      const manifestBody = `${JSON.stringify(manifest)}\n`;
      writeFileDurable(path.join(tmpDir, 'manifest.json'), manifestBody);
      const manifestSha256 = liteEventsSha256(Buffer.from(manifestBody, 'utf8'));
      for (const [file, expected] of shaByFile) {
        if (liteEventsSha256(fs.readFileSync(path.join(tmpDir, file))) !== expected) {
          throw new LiteEventsGenerationError('validation_failed', `read-back sha256 mismatch for ${file}`);
        }
      }
      const ref: LiteGenerationRef = {
        sequence: manifest.sequence,
        manifestSha256,
        sourceBuiltAt: manifest.sourceBuiltAt,
        builtAt: manifest.builtAt,
        validFrom: manifest.validFrom,
        validUntil: manifest.validUntil,
      };
      const finalDir = liteEventsGenerationPath(dir, ref);
      if (!GENERATION_DIR_RE.test(path.basename(finalDir))) {
        throw new LiteEventsGenerationError('validation_failed', 'invalid generation directory name');
      }
      try {
        fs.renameSync(tmpDir, finalDir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') fs.rmSync(tmpDir, { recursive: true, force: true });
        else throw error;
      }
      // Keep the list of dropped generations, each with the moment it left the
      // pointer: the prune grace window is measured from that moment, not from the
      // directory mtime.
      const retired = [...(previousPointer?.retired ?? [])];
      const retiredAt = Date.now();
      const nextCurrent = ref;
      const nextPrevious = previousPointer?.current ?? previousPointer?.previous ?? null;
      const droppedRef = previousPointer?.previous ?? null;
      if (droppedRef) {
        const droppedName = liteEventsGenerationDirName(droppedRef.sequence, droppedRef.manifestSha256);
        const keepName = nextPrevious ? liteEventsGenerationDirName(nextPrevious.sequence, nextPrevious.manifestSha256) : null;
        if (droppedName !== keepName) retired.push({ ref: droppedRef, retiredAt });
      }
      const candidatePointer: LitePointer = {
        version: 3,
        current: nextCurrent,
        previous: nextPrevious,
        retired,
        watermark: Math.max(watermark, manifest.sequence),
      };
      // Drop the retired entries whose grace window is over (and their directories)
      // before the pointer is written, so a reader never sees a retired entry whose
      // directory is already gone.
      const prunedState = pruneLiteEventsGenerations(dir, candidatePointer, {
        now: retiredAt,
        graceMs: input.pruneGraceMs ?? DEFAULT_PRUNE_GRACE_MS,
      });
      // The durable watermark is written *before* the pointer: a crash between the
      // two leaves the watermark ahead of the pointer, which only makes the next
      // sequence stricter (fail-closed), never looser.
      writeWatermark(dir, prunedState.pointer.watermark);
      writePointer(dir, prunedState.pointer);
      const verify = readLiteEventsPointerState(dir);
      if (
        verify.status !== 'ok' ||
        verify.pointer.current?.sequence !== ref.sequence ||
        verify.pointer.current?.manifestSha256 !== ref.manifestSha256
      ) {
        if (previousPointer) writePointer(dir, previousPointer);
        else {
          try {
            fs.unlinkSync(pointerPath(dir));
          } catch {
            /* ignore */
          }
        }
        throw new LiteEventsGenerationError('adopt_verify_failed', 'pointer did not confirm the new generation');
      }
      return { ref, pointer: verify.pointer, pruned: prunedState.removed };
    } catch (error) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      throw error;
    }
  } finally {
    lock.release();
  }
}

function writeFileDurable(file: string, body: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, body);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export interface RollbackLiteEventsGenerationResult {
  pointer: LitePointer;
  restored: LiteGenerationRef;
}

/**
 * Switch the pointer back to `previous`; the replaced generation becomes retired
 * (not `previous`) so the grace window and the prune treat it like any other
 * dropped generation.
 *
 * Rollback refuses a generation that the reader would reject anyway: the target
 * must cover `now` with its lease and its source snapshot must still be fresh.
 * Otherwise the pointer would move, the reader would fall back to R2, and the CLI
 * would report a rollback that serves nothing.
 */
export function rollbackLiteEventsGeneration(
  dir: string,
  options: { lockStaleMs?: number; now?: number; maxSourceAgeMs?: number } = {},
): RollbackLiteEventsGenerationResult {
  const now = options.now ?? Date.now();
  const maxSourceAgeMs = Math.max(1, options.maxSourceAgeMs ?? DEFAULT_MAX_SOURCE_AGE_MS);
  // Same exclusive lock as a publication: a rollback racing a publish would
  // otherwise silently overwrite the pointer that the publish just adopted.
  const lock = acquirePublisherLock(dir, options.lockStaleMs ?? DEFAULT_LOCK_STALE_MS);
  try {
    const state = readLiteEventsPointerState(dir);
    if (state.status !== 'ok') throw new LiteEventsGenerationError('pointer_corrupt', `pointer is ${state.status}`);
    const { pointer } = state;
    if (!pointer.previous) throw new LiteEventsGenerationError('invalid_payload', 'no previous generation to roll back to');
    const target = pointer.previous;
    const loaded = readManifestForRef(dir, target);
    if (loaded.status !== 'ok') throw new LiteEventsGenerationError('validation_failed', 'previous generation manifest is unreadable');
    if (now < target.validFrom || now >= target.validUntil) {
      throw new LiteEventsGenerationError(
        'invalid_lease',
        `previous generation lease does not cover now (validUntil ${target.validUntil}, now ${now})`,
      );
    }
    if (target.sourceBuiltAt > now + MAX_CLOCK_SKEW_MS || target.builtAt > now + MAX_CLOCK_SKEW_MS) {
      throw new LiteEventsGenerationError(
        'invalid_lease',
        'previous generation timestamps are in the future (beyond the allowed clock skew)',
      );
    }
    if (now - target.sourceBuiltAt > maxSourceAgeMs) {
      throw new LiteEventsGenerationError(
        'invalid_lease',
        `previous generation source is too old (${Math.round((now - target.sourceBuiltAt) / 1000)} s)`,
      );
    }
    // The target must actually serve: a readable manifest with a broken document
    // (bad sha, unparsable JSON, wrong shape) would flip the pointer and then hand
    // every request a `document_corrupt` fallback.
    verifyGenerationDocuments(dir, target, loaded.manifest);
    const retired = [...pointer.retired];
    const dropped = pointer.current;
    if (dropped) {
      const droppedName = liteEventsGenerationDirName(dropped.sequence, dropped.manifestSha256);
      const currentName = liteEventsGenerationDirName(target.sequence, target.manifestSha256);
      if (droppedName !== currentName && !retired.some((entry) => liteEventsGenerationDirName(entry.ref.sequence, entry.ref.manifestSha256) === droppedName)) {
        retired.push({ ref: dropped, retiredAt: now });
      }
    }
    const next: LitePointer = {
      version: 3,
      current: target,
      previous: null,
      retired,
      // A rollback never lowers the watermark.
      watermark: Math.max(pointer.watermark, target.sequence, resolveLiteEventsWatermark(dir, pointer).watermark),
    };
    writeWatermark(dir, next.watermark);
    writePointer(dir, next);
    const verify = readLiteEventsPointerState(dir);
    if (verify.status !== 'ok' || verify.pointer.current?.sequence !== next.current!.sequence) {
      writePointer(dir, pointer);
      throw new LiteEventsGenerationError('adopt_verify_failed', 'rollback pointer did not confirm');
    }
    return { pointer: verify.pointer, restored: next.current! };
  } finally {
    lock.release();
  }
}


