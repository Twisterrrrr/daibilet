/**
 * MEDIA.OPEN-SEARCH.V3 batch helpers: PDP selection, JSON/JSONL/CSV input,
 * idempotent state and resume filtering. Pure enough to be unit-tested.
 */
import fs from 'node:fs';
import path from 'node:path';

export function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Normalize a PDP row / imported place into the V3 place shape. */
export function normalizePlace(raw) {
  if (!raw || !raw.name) return null;
  const lat = Number(raw.latitude ?? raw.lat);
  const lon = Number(raw.longitude ?? raw.lon);
  return {
    id: String(raw.sourceKey || raw.id || raw.placeId || raw.name),
    sourceRow: raw.sourceRow ?? raw.row ?? null,
    name: String(raw.name),
    city: String(raw.city || ''),
    region: String(raw.region || ''),
    lat: Number.isFinite(lat) && lat !== 0 ? lat : undefined,
    lon: Number.isFinite(lon) && lon !== 0 ? lon : undefined,
    placeType: raw.placeType || raw.type || '',
    placeSubtype: raw.placeSubtype || raw.subtype || '',
    description: raw.description || '',
    aliases: Array.isArray(raw.aliases) ? raw.aliases : [],
    historicalNames: Array.isArray(raw.historicalNames) ? raw.historicalNames : [],
    englishName: raw.englishName || '',
    imageStatus: raw.imageStatus || '',
    reviewReasons: raw.reviewReasons || [],
  };
}

/** Minimal CSV parser (quoted fields, CRLF/LF). Returns objects keyed by header. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...data] = rows;
  if (!header) return [];
  return data
    .filter((cells) => cells.some((cell) => cell.trim() !== ''))
    .map((cells) =>
      Object.fromEntries(header.map((key, index) => [key.trim(), (cells[index] || '').trim()])),
    );
}

/** Parse JSON array, JSONL or CSV input file into raw place records. */
export function parsePlacesInput(text, ext) {
  const type = String(ext || '').toLowerCase();
  if (type === 'csv') return parseCsv(text);
  if (type === 'jsonl' || type === 'ndjson') {
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }
  const data = JSON.parse(text);
  if (Array.isArray(data)) return data;
  return data.items || data.places || data.pdp || [];
}

export function loadPlacesFromInput(file) {
  const text = fs.readFileSync(file, 'utf8');
  return parsePlacesInput(text, path.extname(file).slice(1));
}

/* ------------------------------------------------------------------ */
/* State + resume                                                      */
/* ------------------------------------------------------------------ */

export function emptyState() {
  return { version: 3, places: {}, updated_at: null };
}

export function loadState(file) {
  try {
    return readJsonFile(file);
  } catch {
    return emptyState();
  }
}

export function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  state.updated_at = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(state, null, 1), 'utf8');
  return state;
}

/** Places that still need processing when --resume is set. */
export function filterResume(places, state) {
  return (places || []).filter((place) => !state?.places?.[place.id]);
}

/** Review-queue rows -> Set of sourceRow values. */
export function reviewRowNumbers(reviewQueue) {
  return new Set((reviewQueue?.reviewRows || []).map((row) => row.row));
}

/** Places from the state that still carry HOLD candidates (--queue hold). */
export function holdPlaceIds(state) {
  return new Set(
    Object.entries(state?.places || {})
      .filter(([, entry]) => (entry.candidates || []).some((c) => c.publication_status === 'HOLD'))
      .map(([id]) => id),
  );
}

export function filterBySelection(places, { rows, holdIds, city, limit } = {}) {
  let out = places;
  if (rows) out = out.filter((p) => rows.has(p.sourceRow));
  if (holdIds) out = out.filter((p) => holdIds.has(p.id));
  if (city) {
    const needle = String(city).toLowerCase();
    out = out.filter((p) => p.city.toLowerCase() === needle);
  }
  if (Number.isFinite(limit) && limit > 0) out = out.slice(0, limit);
  return out;
}

/**
 * Merge newly evaluated candidates into the state entry without resetting
 * operator decisions; guarantees idempotent re-runs.
 */
export function mergeStateEntry(previousEntry, nextEntry) {
  const decisions = new Map(
    (previousEntry?.candidates || [])
      .filter((c) => c.operator_decision)
      .map((c) => [c.original_id || c.id, c.operator_decision]),
  );
  const candidates = (nextEntry.candidates || []).map((c) => {
    const key = c.original_id || c.id;
    return decisions.has(key) ? { ...c, operator_decision: decisions.get(key) } : c;
  });
  return { ...nextEntry, candidates };
}
