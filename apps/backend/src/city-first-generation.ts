/**
 * CityFirst F2/F3: generation publisher, lease and startup readiness.
 *
 * Pure filesystem layer: no env flags, no server wiring, no production switch.
 * It follows the publication contract of the prepared Events sitemap
 * (`apps/web/src/lib/prepared-events-sitemap.ts`): one atomically swapped
 * `pointer.json`, a monotonic sequence, sha256-addressed immutable payloads
 * and a lease window `[validFrom, validUntil)`.
 *
 * Layout:
 *   <dir>/pointer.json                        { version: 1, watermark, current, previous }
 *   <dir>/generations/gen-<seq>-<sha16>.json  immutable payload
 *   <dir>/publisher.lock/lock.json            exclusive publisher lock with owner record
 *
 * Publication order (`publishCityFirstGeneration`):
 *   prepare  - payload is validated and written to a temp file with fsync;
 *   validate - the temp file is read back, digest and shape are re-checked;
 *   publish  - the temp file is renamed to its final immutable name;
 *   adopt    - `pointer.json` is replaced atomically (tmp + fsync + rename),
 *              keeping the previous still-usable generation as `previous`;
 *   verify   - the active generation is re-read through the public reader and
 *              must be the freshly published one, otherwise the previous
 *              pointer is restored and the call throws `adopt_verify_failed`;
 *   retain   - generations not referenced by the pointer and abandoned temp
 *              files are pruned, so disk stays bounded to `current`/`previous`.
 *
 * Publisher lock (`publisher.lock`): an exclusive `mkdir` directory that records
 * `{ pid, acquiredAt }`. A lock older than `lockStaleMs` (default 10 minutes)
 * belongs to a crashed publisher and is reclaimed once; a live lock yields
 * `publisher_busy` and is never removed.
 *
 * Reader contract (`readCityFirstGeneration` / `checkCityFirstReadiness`):
 *   a generation is usable only while its lease covers `now`, its payload
 *   digest matches and `indexes.destinationIndex` is valid; when `current` is
 *   not usable the reader falls back to `previous`; when neither is usable the
 *   caller stays fail-closed (503 no-store) and never loads the full catalog.
 *   Payloads are memoized in-process by file identity (size + mtime), so a
 *   request-path wiring hashes and parses a generation once instead of per
 *   request; any file change invalidates the memo and is re-verified by sha256.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const CITY_FIRST_POINTER_FILE = 'pointer.json';
export const CITY_FIRST_GENERATIONS_DIR = 'generations';
export const CITY_FIRST_PUBLISHER_LOCK = 'publisher.lock';
export const CITY_FIRST_LOCK_FILE = 'lock.json';
/** A lock older than this belongs to a crashed publisher and may be reclaimed. */
export const CITY_FIRST_LOCK_STALE_MS = 10 * 60 * 1000;

const MAX_POINTER_BYTES = 16 * 1024;
const MAX_READ_CACHE_ENTRIES = 4;
const POINTER_TMP_PREFIX = `${CITY_FIRST_POINTER_FILE}.tmp-`;
const MAX_GENERATION_BYTES = 64 * 1024 * 1024;
const PAYLOAD_DIGEST = /^[a-f0-9]{64}$/;
const GENERATION_FILE = /^gen-\d+-[a-f0-9]{16}\.json$/;

export type CityFirstGenerationErrorCode =
  | 'invalid_payload'
  | 'invalid_lease'
  | 'invalid_sequence'
  | 'publisher_busy'
  | 'pointer_corrupt'
  | 'sequence_not_newer'
  | 'validation_failed'
  | 'adopt_verify_failed'
  | 'no_previous_generation';

export class CityFirstGenerationError extends Error {
  readonly code: CityFirstGenerationErrorCode;

  constructor(code: CityFirstGenerationErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'CityFirstGenerationError';
    this.code = code;
  }
}

export interface CityFirstPayload {
  builtAt: number;
  indexes: {
    destinationIndex: Record<string, string[]>;
    venueIndex?: Record<string, string[]>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface CityFirstGenerationRef {
  sequence: number;
  sha256: string;
  builtAt: number;
  validFrom: number;
  validUntil: number;
  file: string;
}

export interface CityFirstPointer {
  version: 1;
  watermark: number;
  current: CityFirstGenerationRef;
  previous: CityFirstGenerationRef | null;
}

export interface PublishCityFirstGenerationInput {
  sequence: number;
  payload: CityFirstPayload;
  leaseMs: number;
  /** Lease start; defaults to `now`. The lease must cover `now`. */
  validFrom?: number;
  now?: number;
  /** Explicit recovery: lets a publication replace an unreadable pointer (no previous kept). */
  recover?: boolean;
  /** Publisher lock older than this is reclaimed from a crashed publisher. */
  lockStaleMs?: number;
}

export type CityFirstReadinessReason = 'ok' | 'missing' | 'corrupt' | 'expired';

export interface CityFirstActiveGeneration {
  meta: CityFirstGenerationRef;
  payload: CityFirstPayload;
  source: 'current' | 'previous';
  leaseRemainingMs: number;
}

export interface CityFirstReadiness {
  ready: boolean;
  reason: CityFirstReadinessReason;
  source: 'current' | 'previous' | null;
  generation: CityFirstGenerationRef | null;
  watermark: number | null;
  leaseRemainingMs: number;
}

export interface PruneCityFirstGenerationsOptions {
  now?: number;
  /** Already-read pointer; when omitted the pointer on disk is used. */
  pointer?: CityFirstPointer | null;
  /** Unreferenced generations younger than this are kept (0 = only current/previous survive). */
  keepYoungerMs?: number;
  /** Abandoned temp files older than this are removed. */
  tmpMaxAgeMs?: number;
}

export interface PruneCityFirstGenerationsResult {
  removed: string[];
  kept: string[];
  failed: Array<{ file: string; reason: string }>;
}

export interface CityFirstReadCacheStats {
  entries: number;
  hits: number;
  misses: number;
}

type GenerationRead =
  | { status: 'ok'; payload: CityFirstPayload }
  | { status: 'missing' }
  | { status: 'corrupt' }
  | { status: 'expired' };

type PointerRead =
  | { status: 'ok'; pointer: CityFirstPointer }
  | { status: 'missing' }
  | { status: 'corrupt' };

function sha256Hex(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isSequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isValidIdIndex(value: unknown): value is Record<string, string[]> {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  if (!keys.length) return false;
  let hasEntry = false;
  for (const key of keys) {
    const ids = value[key];
    if (!Array.isArray(ids)) return false;
    for (const id of ids) {
      if (typeof id !== 'string' || !id.length) return false;
    }
    if (ids.length) hasEntry = true;
  }
  return hasEntry;
}

/** Validates the only payload shape CityFirst needs to serve a city scope. */
export function validateCityFirstPayload(value: unknown): CityFirstPayload {
  if (!isPlainObject(value)) {
    throw new CityFirstGenerationError('invalid_payload', 'payload must be an object');
  }
  if (!isFiniteNumber(value.builtAt) || value.builtAt <= 0) {
    throw new CityFirstGenerationError('invalid_payload', 'payload.builtAt must be a positive epoch ms');
  }
  const indexes = value.indexes;
  if (!isPlainObject(indexes)) {
    throw new CityFirstGenerationError('invalid_payload', 'payload.indexes is required');
  }
  if (!isValidIdIndex(indexes.destinationIndex)) {
    throw new CityFirstGenerationError('invalid_payload', 'payload.indexes.destinationIndex must be a non-empty id index');
  }
  if (indexes.venueIndex !== undefined && !isValidIdIndex(indexes.venueIndex)) {
    throw new CityFirstGenerationError('invalid_payload', 'payload.indexes.venueIndex is invalid');
  }
  return value as CityFirstPayload;
}

function readFileBounded(file: string, maxBytes: number): Buffer | null {
  let fd: number;
  try {
    fd = fs.openSync(file, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) {
      throw new CityFirstGenerationError('validation_failed', `refusing to read ${file}`);
    }
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const bytesRead = fs.readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return offset === buffer.length ? buffer : buffer.subarray(0, offset);
  } finally {
    fs.closeSync(fd);
  }
}

function writeFileDurable(file: string, bytes: Buffer): void {
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function parseGenerationRef(value: unknown): CityFirstGenerationRef | null {
  if (!isPlainObject(value)) return null;
  const { sequence, sha256, builtAt, validFrom, validUntil, file } = value;
  if (!isSequence(sequence)) return null;
  if (typeof sha256 !== 'string' || !PAYLOAD_DIGEST.test(sha256)) return null;
  if (!isFiniteNumber(builtAt) || builtAt <= 0) return null;
  if (!isFiniteNumber(validFrom) || !isFiniteNumber(validUntil) || validUntil <= validFrom) return null;
  if (typeof file !== 'string' || !GENERATION_FILE.test(file)) return null;
  return { sequence, sha256, builtAt, validFrom, validUntil, file };
}

function readPointer(dir: string): PointerRead {
  let bytes: Buffer | null;
  try {
    bytes = readFileBounded(path.join(dir, CITY_FIRST_POINTER_FILE), MAX_POINTER_BYTES);
  } catch {
    return { status: 'corrupt' };
  }
  if (bytes === null) return { status: 'missing' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { status: 'corrupt' };
  }
  if (!isPlainObject(parsed) || parsed.version !== 1 || !isFiniteNumber(parsed.watermark)) {
    return { status: 'corrupt' };
  }
  const watermark = parsed.watermark;
  const current = parseGenerationRef(parsed.current);
  if (!current) return { status: 'corrupt' };
  const rawPrevious = parsed.previous === undefined ? null : parsed.previous;
  const previous = rawPrevious === null ? null : parseGenerationRef(rawPrevious);
  if (rawPrevious !== null && !previous) return { status: 'corrupt' };
  if (current.sequence > watermark) return { status: 'corrupt' };
  if (previous && (
    previous.sequence > watermark
    || previous.sequence === current.sequence
    || previous.file === current.file
  )) {
    return { status: 'corrupt' };
  }
  return { status: 'ok', pointer: { version: 1, watermark, current, previous } };
}

function parseGenerationBytes(bytes: Buffer, expectedSha: string): CityFirstPayload | null {
  if (sha256Hex(bytes) !== expectedSha) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  try {
    return validateCityFirstPayload(parsed);
  } catch {
    return null;
  }
}

interface GenerationReadCacheEntry {
  statKey: string;
  sha256: string;
  payload: CityFirstPayload;
}

const generationReadCache = new Map<string, GenerationReadCacheEntry>();
let generationReadCacheHits = 0;
let generationReadCacheMisses = 0;

/** Test/metrics hook: drops payloads held by the in-process read memo. */
export function clearCityFirstGenerationReadCache(): void {
  generationReadCache.clear();
}

/** Observability hook: memo size and hit/miss counters since process start. */
export function getCityFirstGenerationReadCacheStats(): CityFirstReadCacheStats {
  return { entries: generationReadCache.size, hits: generationReadCacheHits, misses: generationReadCacheMisses };
}

function rememberGeneration(key: string, entry: GenerationReadCacheEntry): void {
  generationReadCache.delete(key);
  generationReadCache.set(key, entry);
  while (generationReadCache.size > MAX_READ_CACHE_ENTRIES) {
    const oldest = generationReadCache.keys().next().value;
    if (oldest === undefined) break;
    generationReadCache.delete(oldest);
  }
}

function readGeneration(dir: string, ref: CityFirstGenerationRef, now: number): GenerationRead {
  if (now < ref.validFrom || now >= ref.validUntil) return { status: 'expired' };
  const full = path.join(dir, CITY_FIRST_GENERATIONS_DIR, ref.file);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch (error) {
    generationReadCache.delete(full);
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'missing' } : { status: 'corrupt' };
  }
  if (!stat.isFile() || stat.size > MAX_GENERATION_BYTES) {
    generationReadCache.delete(full);
    return { status: 'corrupt' };
  }
  // The memo key includes file identity: a rewritten payload always re-verifies.
  const statKey = `${stat.size}:${stat.mtimeMs}`;
  const cached = generationReadCache.get(full);
  if (cached && cached.statKey === statKey && cached.sha256 === ref.sha256) {
    generationReadCacheHits += 1;
    return { status: 'ok', payload: cached.payload };
  }
  generationReadCacheMisses += 1;
  let bytes: Buffer | null;
  try {
    bytes = readFileBounded(full, MAX_GENERATION_BYTES);
  } catch {
    generationReadCache.delete(full);
    return { status: 'corrupt' };
  }
  if (bytes === null) {
    generationReadCache.delete(full);
    return { status: 'missing' };
  }
  const payload = parseGenerationBytes(bytes, ref.sha256);
  if (!payload) {
    generationReadCache.delete(full);
    return { status: 'corrupt' };
  }
  rememberGeneration(full, { statKey, sha256: ref.sha256, payload });
  return { status: 'ok', payload };
}

function writePointerAtomic(dir: string, pointer: CityFirstPointer): void {
  const target = path.join(dir, CITY_FIRST_POINTER_FILE);
  const temp = path.join(dir, `${CITY_FIRST_POINTER_FILE}.tmp-${process.pid}-${randomUUID()}`);
  writeFileDurable(temp, Buffer.from(JSON.stringify(pointer), 'utf8'));
  try {
    fs.renameSync(temp, target);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

function publisherLockAgeMs(lock: string, now: number): number | null {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(lock, CITY_FIRST_LOCK_FILE), 'utf8')) as { acquiredAt?: unknown };
    if (isFiniteNumber(meta?.acquiredAt)) return now - meta.acquiredAt;
  } catch {
    // Fall back to the directory timestamp when the owner record is unreadable.
  }
  try {
    return now - fs.statSync(lock).mtimeMs;
  } catch {
    return null;
  }
}

function acquirePublisherLock(lock: string, now: number, staleMs: number): void {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.mkdirSync(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const age = publisherLockAgeMs(lock, now);
      if (attempt === 0 && age !== null && age > staleMs) {
        // A crashed publisher cannot release its own lock; only a stale lock is reclaimed.
        fs.rmSync(lock, { recursive: true, force: true });
        continue;
      }
      throw new CityFirstGenerationError('publisher_busy');
    }
    try {
      writeFileDurable(
        path.join(lock, CITY_FIRST_LOCK_FILE),
        Buffer.from(JSON.stringify({ pid: process.pid, acquiredAt: now }), 'utf8'),
      );
    } catch (error) {
      fs.rmSync(lock, { recursive: true, force: true });
      throw error;
    }
    return;
  }
  throw new CityFirstGenerationError('publisher_busy');
}

function releasePublisherLock(lock: string): void {
  fs.rmSync(lock, { recursive: true, force: true });
}

function withPublisherLock<T>(dir: string, now: number, lockStaleMs: number, task: () => T): T {
  const lock = path.join(dir, CITY_FIRST_PUBLISHER_LOCK);
  acquirePublisherLock(lock, now, lockStaleMs);
  try {
    return task();
  } finally {
    releasePublisherLock(lock);
  }
}

/**
 * Retention: keeps the generations the pointer references (`current`/`previous`)
 * and removes orphaned payloads plus abandoned temp files. Called under the
 * publisher lock after a successful publication; safe to call standalone too.
 * Without a readable pointer no generation is removed - nothing can be proven
 * orphaned in that state.
 */
export function pruneCityFirstGenerations(
  dir: string,
  options: PruneCityFirstGenerationsOptions = {},
): PruneCityFirstGenerationsResult {
  const now = options.now ?? Date.now();
  const keepYoungerMs = Math.max(0, options.keepYoungerMs ?? 0);
  const tmpMaxAgeMs = Math.max(0, options.tmpMaxAgeMs ?? 60_000);
  let pointer: CityFirstPointer | null = null;
  if (options.pointer !== undefined) {
    pointer = options.pointer;
  } else {
    const pointerRead = readPointer(dir);
    pointer = pointerRead.status === 'ok' ? pointerRead.pointer : null;
  }
  const keep = new Set<string>();
  if (pointer?.current?.file) keep.add(pointer.current.file);
  if (pointer?.previous?.file) keep.add(pointer.previous.file);
  const result: PruneCityFirstGenerationsResult = { removed: [], kept: [], failed: [] };
  const drop = (full: string, file: string) => {
    try {
      fs.rmSync(full, { force: true });
      result.removed.push(file);
    } catch (error) {
      result.failed.push({ file, reason: error instanceof Error ? error.message : String(error) });
    }
  };

  // Abandoned pointer temp files at the root.
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(POINTER_TMP_PREFIX)) continue;
      const full = path.join(dir, name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (now - stat.mtimeMs < tmpMaxAgeMs) result.kept.push(name);
      else drop(full, name);
    }
  } catch {
    // A missing root directory means there is nothing to prune.
  }

  const generationsDir = path.join(dir, CITY_FIRST_GENERATIONS_DIR);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(generationsDir, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile()) continue;
    const file = entry.name;
    const isTemp = file.includes('.tmp-');
    if (!isTemp && !GENERATION_FILE.test(file)) continue;
    if (!isTemp && keep.has(file)) {
      result.kept.push(file);
      continue;
    }
    const full = path.join(generationsDir, file);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (isTemp) {
      if (now - stat.mtimeMs < tmpMaxAgeMs) result.kept.push(file);
      else drop(full, file);
      continue;
    }
    if (!pointer) {
      result.kept.push(file);
      continue;
    }
    if (keepYoungerMs > 0 && now - stat.mtimeMs < keepYoungerMs) {
      result.kept.push(file);
      continue;
    }
    drop(full, file);
  }
  return result;
}

function restorePointer(dir: string, pointer: CityFirstPointer | null): void {
  if (pointer) {
    writePointerAtomic(dir, pointer);
    return;
  }
  fs.rmSync(path.join(dir, CITY_FIRST_POINTER_FILE), { force: true });
}

/**
 * Active CityFirst generation: `current` while its lease is valid and its payload
 * is intact, otherwise the `previous` generation. `null` means the caller must
 * stay fail-closed (503 no-store) - there is no full-catalog fallback here.
 */
export function readCityFirstGeneration(dir: string, now: number = Date.now()): CityFirstActiveGeneration | null {
  const pointerRead = readPointer(dir);
  if (pointerRead.status !== 'ok') return null;
  const { pointer } = pointerRead;
  const candidates: Array<{ source: 'current' | 'previous'; ref: CityFirstGenerationRef | null }> = [
    { source: 'current', ref: pointer.current },
    { source: 'previous', ref: pointer.previous },
  ];
  for (const candidate of candidates) {
    if (!candidate.ref) continue;
    const result = readGeneration(dir, candidate.ref, now);
    if (result.status === 'ok') {
      return {
        meta: candidate.ref,
        payload: result.payload,
        source: candidate.source,
        leaseRemainingMs: Math.max(0, candidate.ref.validUntil - now),
      };
    }
  }
  return null;
}

/** F3 startup readiness: decides whether the CityFirst read path may serve at all. */
export function checkCityFirstReadiness(dir: string, now: number = Date.now()): CityFirstReadiness {
  const pointerRead = readPointer(dir);
  if (pointerRead.status === 'missing') {
    return { ready: false, reason: 'missing', source: null, generation: null, watermark: null, leaseRemainingMs: 0 };
  }
  if (pointerRead.status === 'corrupt') {
    return { ready: false, reason: 'corrupt', source: null, generation: null, watermark: null, leaseRemainingMs: 0 };
  }
  const { pointer } = pointerRead;
  const candidates: Array<{ source: 'current' | 'previous'; ref: CityFirstGenerationRef | null }> = [
    { source: 'current', ref: pointer.current },
    { source: 'previous', ref: pointer.previous },
  ];
  const failures: GenerationRead['status'][] = [];
  for (const candidate of candidates) {
    if (!candidate.ref) continue;
    const result = readGeneration(dir, candidate.ref, now);
    if (result.status === 'ok') {
      return {
        ready: true,
        reason: 'ok',
        source: candidate.source,
        generation: candidate.ref,
        watermark: pointer.watermark,
        leaseRemainingMs: Math.max(0, candidate.ref.validUntil - now),
      };
    }
    failures.push(result.status);
  }
  const reason: CityFirstReadinessReason = failures.length > 0 && failures.every((status) => status === 'expired')
    ? 'expired'
    : 'corrupt';
  return { ready: false, reason, source: null, generation: null, watermark: pointer.watermark, leaseRemainingMs: 0 };
}

/**
 * prepare -> validate -> publish -> adopt -> verify.
 * Serialized by an exclusive `publisher.lock` directory; the pointer swap keeps
 * the last still-usable generation as `previous` and is re-verified after the
 * swap (a failed verification restores the previous pointer).
 */
export function publishCityFirstGeneration(dir: string, input: PublishCityFirstGenerationInput): CityFirstGenerationRef {
  const now = input.now ?? Date.now();
  if (!isSequence(input.sequence)) {
    throw new CityFirstGenerationError('invalid_sequence', 'sequence must be a positive safe integer');
  }
  if (!isFiniteNumber(input.leaseMs) || input.leaseMs <= 0) {
    throw new CityFirstGenerationError('invalid_lease', 'leaseMs must be a positive number');
  }
  const validFrom = input.validFrom ?? now;
  const validUntil = validFrom + input.leaseMs;
  if (!(validFrom <= now && now < validUntil)) {
    throw new CityFirstGenerationError('invalid_lease', 'lease window must cover publication time');
  }
  const payload = validateCityFirstPayload(input.payload);
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  if (raw.length > MAX_GENERATION_BYTES) {
    throw new CityFirstGenerationError('invalid_payload', 'payload exceeds the generation size limit');
  }
  const sha256 = sha256Hex(raw);
  const file = `gen-${input.sequence}-${sha256.slice(0, 16)}.json`;
  const ref: CityFirstGenerationRef = {
    sequence: input.sequence,
    sha256,
    builtAt: payload.builtAt,
    validFrom,
    validUntil,
    file,
  };

  fs.mkdirSync(path.join(dir, CITY_FIRST_GENERATIONS_DIR), { recursive: true });
  const lockStaleMs = input.lockStaleMs ?? CITY_FIRST_LOCK_STALE_MS;
  return withPublisherLock(dir, now, lockStaleMs, () => {
    const pointerRead = readPointer(dir);
    if (pointerRead.status === 'corrupt' && input.recover !== true) {
      throw new CityFirstGenerationError('pointer_corrupt', 'refusing to guess over an unreadable pointer; pass recover to replace it');
    }
    const oldPointer = pointerRead.status === 'ok' ? pointerRead.pointer : null;
    if (oldPointer && input.sequence <= oldPointer.watermark) {
      throw new CityFirstGenerationError(
        'sequence_not_newer',
        `sequence ${input.sequence} must be greater than watermark ${oldPointer.watermark}`,
      );
    }

    // prepare: durable write of an immutable, content-addressed file
    const target = path.join(dir, CITY_FIRST_GENERATIONS_DIR, file);
    const temp = path.join(dir, CITY_FIRST_GENERATIONS_DIR, `${file}.tmp-${process.pid}-${randomUUID()}`);
    writeFileDurable(temp, raw);

    // validate: read back what actually hit the disk
    let tempBytes: Buffer | null = null;
    try {
      tempBytes = readFileBounded(temp, MAX_GENERATION_BYTES);
    } catch {
      tempBytes = null;
    }
    const validated = tempBytes ? parseGenerationBytes(tempBytes, sha256) : null;
    if (!validated) {
      fs.rmSync(temp, { force: true });
      throw new CityFirstGenerationError('validation_failed', 'written generation does not round-trip');
    }

    // publish: final name inside the generations directory
    try {
      fs.renameSync(temp, target);
    } catch (error) {
      fs.rmSync(temp, { force: true });
      throw error;
    }

    // adopt: keep the last generation that is still usable right now
    const previousCandidates = oldPointer ? [oldPointer.current, oldPointer.previous] : [];
    let previous: CityFirstGenerationRef | null = null;
    for (const candidate of previousCandidates) {
      if (!candidate || candidate.file === file) continue;
      if (readGeneration(dir, candidate, now).status === 'ok') {
        previous = candidate;
        break;
      }
    }
    const pointer: CityFirstPointer = { version: 1, watermark: input.sequence, current: ref, previous };
    writePointerAtomic(dir, pointer);

    // verify: the public reader must resolve the new generation as `current`
    const active = readCityFirstGeneration(dir, now);
    if (!active || active.source !== 'current' || active.meta.sha256 !== sha256) {
      restorePointer(dir, oldPointer);
      throw new CityFirstGenerationError('adopt_verify_failed');
    }

    // retention: only current/previous survive; orphan payloads and abandoned temps go
    pruneCityFirstGenerations(dir, { now, pointer });
    return ref;
  });
}

/** Explicit rollback: swap `current` with a still-usable `previous`. */
export function rollbackCityFirstGeneration(dir: string, now: number = Date.now()): CityFirstGenerationRef {
  return withPublisherLock(dir, now, CITY_FIRST_LOCK_STALE_MS, () => {
    const pointerRead = readPointer(dir);
    if (pointerRead.status !== 'ok') {
      throw new CityFirstGenerationError(
        pointerRead.status === 'missing' ? 'no_previous_generation' : 'pointer_corrupt',
      );
    }
    const { pointer } = pointerRead;
    if (!pointer.previous) {
      throw new CityFirstGenerationError('no_previous_generation');
    }
    const check = readGeneration(dir, pointer.previous, now);
    if (check.status !== 'ok') {
      throw new CityFirstGenerationError('validation_failed', `previous generation is not usable: ${check.status}`);
    }
    writePointerAtomic(dir, {
      version: 1,
      watermark: pointer.watermark,
      current: pointer.previous,
      previous: pointer.current,
    });
    return pointer.previous;
  });
}
