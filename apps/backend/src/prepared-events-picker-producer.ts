import { createHash } from 'node:crypto';

import { buildPublicDestinationRowsFromSessions } from './public-destination.js';
import {
  isPickerGeneration,
  PICKER_SCHEMA,
  validatePreparedPickerArtifact,
  type PickerGeneration,
  type PickerRow,
} from './prepared-events-picker-contract.js';
import type { PublicSessionDto } from './types/public.js';

const SOURCE_MAX_BYTES = 128 * 1024 * 1024;
const SOURCE_MAX_ROWS = 200_000;

type BuildResult = { status: 'ready'; bytes: Buffer; sha256: string }
  | { status: 'not-ready'; reason: 'size' | 'invalid' | 'identity' | 'stale' | 'empty' | 'missing' };

/**
 * Offline producer. Call only with already verified snapshot bytes and generation metadata
 * supplied by the approving publisher. It neither resolves active input nor publishes output.
 */
export function buildPreparedEventsPicker(
  rawSnapshot: Uint8Array,
  expected: PickerGeneration,
  clock: { nowMs: number; maxAgeMs: number },
): BuildResult {
  if (!isPickerGeneration(expected) || !Number.isSafeInteger(clock.nowMs) || clock.nowMs < 1
    || !Number.isSafeInteger(clock.maxAgeMs) || clock.maxAgeMs < 1) return { status: 'not-ready', reason: 'invalid' };
  if (rawSnapshot.byteLength > SOURCE_MAX_BYTES) return { status: 'not-ready', reason: 'size' };
  const age = clock.nowMs - expected.builtAtMs;
  if (age < 0 || age > clock.maxAgeMs) return { status: 'not-ready', reason: 'stale' };
  if (createHash('sha256').update(rawSnapshot).digest('hex') !== expected.sourceSha256) {
    return { status: 'not-ready', reason: 'identity' };
  }
  try {
    const snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawSnapshot));
    if (!snapshot || snapshot.version !== 3 || !Array.isArray(snapshot.sessions) || snapshot.sessions.length > SOURCE_MAX_ROWS) {
      return { status: 'not-ready', reason: 'invalid' };
    }
    if (snapshot.builtAt !== expected.builtAtMs) return { status: 'not-ready', reason: 'identity' };
    // Reuse the exact public grouping, availability gate and sorting. Do not reconstruct this
    // from the editorial registry, filter by a different definition or invent regional selectors.
    const rows: PickerRow[] = buildPublicDestinationRowsFromSessions(snapshot.sessions as PublicSessionDto[]).map(
      ({id, slug, sourceSlug, name, type, events, venues}) =>
        ({id: id ?? '', slug: slug ?? '', sourceSlug: sourceSlug ?? '', name, type, events, venues, legacyScopeName: name}),
    );
    const generation = { id: expected.id, sourceSha256: expected.sourceSha256, builtAtMs: expected.builtAtMs };
    const bytes = Buffer.from(JSON.stringify({ schema: PICKER_SCHEMA, generation, rows }));
    const result = validatePreparedPickerArtifact(bytes, expected, clock);
    if (result.status !== 'ready') return result;
    return { status: 'ready', bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch {
    return { status: 'not-ready', reason: 'invalid' };
  }
}
