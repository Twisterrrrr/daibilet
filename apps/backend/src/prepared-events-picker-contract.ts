export const PICKER_SCHEMA = 'daibilet-events-picker-v1';
export const PICKER_MAX_BYTES = 128 * 1024;
export const PICKER_MAX_ROWS = 1000;

export type PickerGeneration = { id: string; sourceSha256: string; builtAtMs: number };
export type PickerRow = {
  id: string; slug: string; sourceSlug: string; name: string;
  type: 'city' | 'region'; events: number; venues: number;
  /** Scope hint for the exact legacy name matcher. Not the canonical URL slug or proof of region membership. */
  legacyScopeName: string;
};
export type PickerArtifact = { schema: typeof PICKER_SCHEMA; generation: PickerGeneration; rows: PickerRow[] };
export type PickerValidation = { status: 'ready'; value: PickerArtifact } | {
  status: 'not-ready';
  reason: 'missing' | 'size' | 'invalid' | 'identity' | 'stale' | 'empty';
};

const record = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const exactKeys = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key));
const clean = (v: unknown, max = 160): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max && v.trim() === v && !/[\u0000-\u001f\u007f]/u.test(v);
const slug = (v: unknown): v is string => clean(v) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(v);
const sourceAlias = (v: unknown): v is string => clean(v) && /^[a-zа-яё0-9]+(?:-[a-zа-яё0-9]+)*$/u.test(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const sha = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v);
const validEpoch = (v: unknown): v is number => count(v) && v > 0 && v <= 8_640_000_000_000_000;

export function isPickerGeneration(v: unknown): v is PickerGeneration {
  return record(v) && exactKeys(v, ['id', 'sourceSha256', 'builtAtMs'])
    && clean(v.id, 100) && /^[A-Za-z0-9._:-]+$/u.test(v.id) && sha(v.sourceSha256) && validEpoch(v.builtAtMs);
}

function isPickerRow(v: unknown): v is PickerRow {
  return record(v) && exactKeys(v, ['id','slug','sourceSlug','name','type','events','venues','legacyScopeName'])
    && clean(v.id) && slug(v.slug) && sourceAlias(v.sourceSlug) && clean(v.name)
    && (v.type === 'city' || v.type === 'region') && count(v.events) && v.events > 0 && count(v.venues)
    && v.legacyScopeName === v.name;
}

function rowsAreUnique(rows: PickerRow[]): boolean {
  const ids = new Set<string>();
  const aliases = new Map<string, string>();
  for (const row of rows) {
    if (ids.has(row.id)) return false;
    ids.add(row.id);
    for (const alias of [row.slug, row.sourceSlug, row.name]) {
      const k = alias.normalize('NFKC').toLocaleLowerCase('ru');
      if (aliases.has(k) && aliases.get(k) !== row.id) return false;
      aliases.set(k, row.id);
    }
  }
  return true;
}

/** Only bounded sidecar bytes enter this process. No source-file, API, SQL or rebuild fallback. */
export function validatePreparedPickerArtifact(
  raw: Uint8Array | null,
  expected: PickerGeneration,
  clock: { nowMs: number; maxAgeMs: number },
): PickerValidation {
  if (!isPickerGeneration(expected) || !validEpoch(clock.nowMs) || !count(clock.maxAgeMs) || clock.maxAgeMs === 0) {
    return { status: 'not-ready', reason: 'invalid' };
  }
  if (!raw || raw.byteLength === 0) return { status: 'not-ready', reason: 'missing' };
  if (raw.byteLength > PICKER_MAX_BYTES) return { status: 'not-ready', reason: 'size' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    return { status: 'not-ready', reason: 'invalid' };
  }
  if (!record(parsed) || !exactKeys(parsed, ['schema','generation','rows']) || parsed.schema !== PICKER_SCHEMA
    || !isPickerGeneration(parsed.generation) || !Array.isArray(parsed.rows)) return { status: 'not-ready', reason: 'invalid' };
  const { generation, rows } = parsed;
  if (generation.id !== expected.id || generation.sourceSha256 !== expected.sourceSha256 || generation.builtAtMs !== expected.builtAtMs) {
    return { status: 'not-ready', reason: 'identity' };
  }
  const age = clock.nowMs - generation.builtAtMs;
  if (age < 0 || age > clock.maxAgeMs) return { status: 'not-ready', reason: 'stale' };
  if (rows.length === 0) return { status: 'not-ready', reason: 'empty' };
  if (rows.length > PICKER_MAX_ROWS || !rows.every(isPickerRow) || !rowsAreUnique(rows)) {
    return { status: 'not-ready', reason: 'invalid' };
  }
  return { status: 'ready', value: { schema: PICKER_SCHEMA, generation, rows } };
}
