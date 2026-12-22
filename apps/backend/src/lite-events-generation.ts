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
} from './lite-events-types.js';

export const LITE_EVENTS_POINTER_FILE = 'pointer.json';
export const LITE_EVENTS_GENERATIONS_DIR = 'generations';
export const LITE_EVENTS_LOCK_FILE = 'publisher.lock';

const MAX_POINTER_BYTES = 32 * 1024;
const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const MAX_CITY_DOC_BYTES = 32 * 1024 * 1024;
const MAX_FACETS_DOC_BYTES = 64 * 1024 * 1024;
const DEFAULT_LOCK_STALE_MS = 10 * 60 * 1000;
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
  if (!isPlainObject(parsed) || parsed.version !== 1) return { status: 'corrupt' };
  const current = parsed.current ?? null;
  const previous = parsed.previous ?? null;
  if (current !== null && !isLiteGenerationRef(current)) return { status: 'corrupt' };
  if (previous !== null && !isLiteGenerationRef(previous)) return { status: 'corrupt' };
  return { status: 'ok', pointer: { version: 1, current: current as LiteGenerationRef | null, previous: previous as LiteGenerationRef | null } };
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
  if (typeof value.builtAt !== 'number' || !Number.isFinite(value.builtAt) || value.builtAt <= 0) {
    throw new LiteEventsGenerationError('invalid_manifest', 'builtAt must be a positive epoch ms');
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
    if (manifest.validFrom !== ref.validFrom || manifest.validUntil !== ref.validUntil) return { status: 'corrupt' };
    return { status: 'ok', manifest };
  } catch {
    return { status: 'corrupt' };
  }
}

export type LiteGenerationResolution =
  | { status: 'ok'; source: 'current' | 'previous'; ref: LiteGenerationRef; manifest: LiteEventsManifest }
  | { status: 'missing' }
  | { status: 'corrupt' }
  | { status: 'expired' };

/** Resolve the generation a reader should serve now (current, else previous). */
export function resolveLiteEventsGeneration(dir: string, now = Date.now()): LiteGenerationResolution {
  const state = readLiteEventsPointerState(dir);
  if (state.status === 'missing') return { status: 'missing' };
  if (state.status === 'corrupt') return { status: 'corrupt' };
  const { pointer } = state;
  if (!pointer.current && !pointer.previous) return { status: 'missing' };
  let sawExpired = false;
  const candidates: Array<['current' | 'previous', LiteGenerationRef | null]> = [
    ['current', pointer.current],
    ['previous', pointer.previous],
  ];
  for (const [source, ref] of candidates) {
    if (!ref) continue;
    const loaded = readManifestForRef(dir, ref);
    if (loaded.status !== 'ok') continue;
    if (now < ref.validFrom || now >= ref.validUntil) {
      sawExpired = true;
      continue;
    }
    return { status: 'ok', source, ref, manifest: loaded.manifest };
  }
  return sawExpired ? { status: 'expired' } : { status: 'corrupt' };
}

function writePointer(dir: string, pointer: LitePointer): void {
  writeFileAtomic(pointerPath(dir), `${JSON.stringify(pointer)}\n`);
}

interface PublisherLock {
  release(): void;
}

function acquirePublisherLock(dir: string, now: number, staleMs: number): PublisherLock {
  fs.mkdirSync(dir, { recursive: true });
  const lockPath = path.join(dir, LITE_EVENTS_LOCK_FILE);
  const acquire = (): PublisherLock => {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: now, nonce: randomUUID() }));
    } finally {
      fs.closeSync(fd);
    }
    return {
      release() {
        try {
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
  let stale = false;
  try {
    stale = now - fs.statSync(lockPath).mtimeMs > staleMs;
  } catch {
    stale = true;
  }
  if (!stale) throw new LiteEventsGenerationError('publisher_busy', 'publisher.lock is held by another publisher');
  try {
    fs.unlinkSync(lockPath);
  } catch {
    /* ignore */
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
}

export interface PublishLiteEventsGenerationResult {
  ref: LiteGenerationRef;
  pointer: LitePointer;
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

  const shaByFile = new Map<string, string>([[manifest.facets.file, manifest.facets.sha256]]);
  for (const entry of Object.values(manifest.cities)) shaByFile.set(entry.file, entry.sha256);
  for (const [file, expected] of shaByFile) {
    const body = input.files.get(file);
    if (body === undefined) throw new LiteEventsGenerationError('invalid_payload', `missing file ${file}`);
    const digest = liteEventsSha256(typeof body === 'string' ? Buffer.from(body, 'utf8') : body);
    if (digest !== expected) throw new LiteEventsGenerationError('validation_failed', `sha256 mismatch for ${file}`);
  }

  const lock = acquirePublisherLock(dir, now, input.lockStaleMs ?? DEFAULT_LOCK_STALE_MS);
  try {
    const pointerState = readLiteEventsPointerState(dir);
    if (pointerState.status === 'corrupt' && !input.recover) {
      throw new LiteEventsGenerationError('pointer_corrupt', 'pointer.json is unreadable; pass recover to replace it');
    }
    const previousPointer: LitePointer | null = pointerState.status === 'ok' ? pointerState.pointer : null;
    const watermark = Math.max(previousPointer?.current?.sequence ?? 0, previousPointer?.previous?.sequence ?? 0);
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
      const nextPointer: LitePointer = {
        version: 1,
        current: ref,
        previous: previousPointer?.current ?? previousPointer?.previous ?? null,
      };
      writePointer(dir, nextPointer);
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
      return { ref, pointer: verify.pointer };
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

/** Switch the pointer back to `previous`; the replaced generation stays as `previous`. */
export function rollbackLiteEventsGeneration(
  dir: string,
  options: { now?: number } = {},
): RollbackLiteEventsGenerationResult {
  const state = readLiteEventsPointerState(dir);
  if (state.status !== 'ok') throw new LiteEventsGenerationError('pointer_corrupt', `pointer is ${state.status}`);
  const { pointer } = state;
  if (!pointer.previous) throw new LiteEventsGenerationError('invalid_payload', 'no previous generation to roll back to');
  const loaded = readManifestForRef(dir, pointer.previous);
  if (loaded.status !== 'ok') throw new LiteEventsGenerationError('validation_failed', 'previous generation manifest is unreadable');
  const next: LitePointer = { version: 1, current: pointer.previous, previous: pointer.current };
  writePointer(dir, next);
  const verify = readLiteEventsPointerState(dir);
  if (verify.status !== 'ok' || verify.pointer.current?.sequence !== next.current!.sequence) {
    writePointer(dir, pointer);
    throw new LiteEventsGenerationError('adopt_verify_failed', 'rollback pointer did not confirm');
  }
  return { pointer: verify.pointer, restored: next.current! };
}


