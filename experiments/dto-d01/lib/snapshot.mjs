/**
 * D01 snapshot access + shape guard.
 *
 * Reads the same artifact the API serves (disk v2/v3 `public-catalog-dto.json`):
 * `{ version, builtAt, expiresAt, staleUntil, sessions[], indexes?, sessionsBytes? }`.
 * Nothing here writes to the repository or to production paths.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { loadSnapshotMeasured, processMemory, round, sha256 } from './measure.mjs';

export const SUPPORTED_VERSIONS = Object.freeze([2, 3]);

/**
 * Control snapshot pinned by the 23.12.2026 audit: v3, builtAt
 * 2026-12-23T07:22:35.696Z, 27 431 369 bytes. The audit could NOT prove this
 * file is the one the serving pointer exposes, so a match here means
 * "the audited artifact", not "the live generation".
 */
export const CONTROL_SNAPSHOT = Object.freeze({
  sha256: 'a1ddfe97057c551e0876d3ff758a88e713ba46603ab53396eb0bdccef46c4685',
  size: 27431369,
  builtAt: 1798010555696,
  version: 3,
});

export function isControlSnapshot(sha256Value) {
  return sha256Value === CONTROL_SNAPSHOT.sha256;
}

/** Re-read + parse the file once, for deserialization timing loops. */
export function measureParse(filePath) {
  const started = performance.now();
  const raw = fs.readFileSync(filePath, 'utf8');
  const readMs = performance.now() - started;
  const t0 = performance.now();
  const parsed = JSON.parse(raw);
  const parseMs = performance.now() - t0;
  return { readMs: round(readMs), parseMs: round(parseMs), sessions: parsed.sessions?.length ?? null, parsed };
}

/** Validate the envelope the harness depends on. Throws on anything else. */
export function assertSnapshot(snapshot, source) {
  if (!snapshot || typeof snapshot !== 'object') throw new Error(`${source}: not an object`);
  if (!SUPPORTED_VERSIONS.includes(snapshot.version)) {
    throw new Error(`${source}: unsupported snapshot version ${snapshot.version}`);
  }
  if (!Array.isArray(snapshot.sessions)) throw new Error(`${source}: sessions is not an array`);
  if (!snapshot.builtAt) throw new Error(`${source}: missing builtAt`);
  return {
    version: snapshot.version,
    builtAt: snapshot.builtAt,
    builtAtIso: new Date(snapshot.builtAt).toISOString(),
    expiresAt: snapshot.expiresAt ?? null,
    staleUntil: snapshot.staleUntil ?? null,
    rows: snapshot.sessions.length,
    hasIndexes: Boolean(snapshot.indexes),
    sessionsBytes: snapshot.sessionsBytes ?? null,
  };
}

export async function readSnapshot(filePath) {
  const measured = await loadSnapshotMeasured(filePath);
  const envelope = assertSnapshot(measured.snapshot, filePath);
  return { ...measured, envelope };
}

export function readSnapshotSync(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const t0 = performance.now();
  const snapshot = JSON.parse(raw);
  const parseMs = performance.now() - t0;
  return { snapshot, parseMs: round(parseMs), contentBytes: Buffer.byteLength(raw, 'utf8'), sha256: sha256(Buffer.from(raw, 'utf8')) };
}

/** Thin envelope for reports: never copies rows. */
export function envelopeOf(snapshot) {
  return assertSnapshot(snapshot, 'envelopeOf');
}

export async function fileExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function memoryNow() {
  return processMemory();
}
