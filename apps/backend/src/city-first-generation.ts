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
 *
 * Publication order (`publishCityFirstGeneration`):
 *   prepare  - payload is validated and written to a temp file with fsync;
 *   validate - the temp file is read back, digest and shape are re-checked;
 *   publish  - the temp file is renamed to its final immutable name;
 *   adopt    - `pointer.json` is replaced atomically (tmp + fsync + rename),
 *              keeping the previous still-usable generation as `previous`;
 *   verify   - the active generation is re-read through the public reader and
 *              must be the freshly published one, otherwise the previous
 *              pointer is restored and the call throws `adopt_verify_failed`.
 *
 * Reader contract (`readCityFirstGeneration` / `checkCityFirstReadiness`):
 *   a generation is usable only while its lease covers `now`, its payload
 *   digest matches and `indexes.destinationIndex` is valid; when `current` is
 *   not usable the reader falls back to `previous`; when neither is usable the
 *   caller stays fail-closed (503 no-store) and never loads the full catalog.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const CITY_FIRST_POINTER_FILE = 'pointer.json';
export const CITY_FIRST_GENERATIONS_DIR = 'generations';
export const CITY_FIRST_PUBLISHER_LOCK = 'publisher.lock';

const MAX_POINTER_BYTES = 16 * 1024;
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

function readGeneration(dir: string, ref: CityFirstGenerationRef, now: number): GenerationRead {
  if (now < ref.validFrom || now >= ref.validUntil) return { status: 'expired' };
  let bytes: Buffer | null;
  try {
    bytes = readFileBounded(path.join(dir, CITY_FIRST_GENERATIONS_DIR, ref.file), MAX_GENERATION_BYTES);
  } catch {
    return { status: 'corrupt' };
  }
  if (bytes === null) return { status: 'missing' };
  const payload = parseGenerationBytes(bytes, ref.sha256);
  if (!payload) return { status: 'corrupt' };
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

function withPublisherLock<T>(dir: string, task: () => T): T {
  const lock = path.join(dir, CITY_FIRST_PUBLISHER_LOCK);
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new CityFirstGenerationError('publisher_busy');
    }
    throw error;
  }
  try {
    return task();
  } finally {
    fs.rmdirSync(lock);
  }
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
  return withPublisherLock(dir, () => {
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
    writePointerAtomic(dir, { version: 1, watermark: input.sequence, current: ref, previous });

    // verify: the public reader must resolve the new generation as `current`
    const active = readCityFirstGeneration(dir, now);
    if (!active || active.source !== 'current' || active.meta.sha256 !== sha256) {
      restorePointer(dir, oldPointer);
      throw new CityFirstGenerationError('adopt_verify_failed');
    }
    return ref;
  });
}

/** Explicit rollback: swap `current` with a still-usable `previous`. */
export function rollbackCityFirstGeneration(dir: string, now: number = Date.now()): CityFirstGenerationRef {
  return withPublisherLock(dir, () => {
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
