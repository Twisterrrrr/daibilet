/**
 * MEDIA.STUDIO.V1 store: imports the existing V3 QA pack (no re-search, no
 * re-download), keeps editorial decisions in var/media-studio/state.json and
 * exports them in the QA pack format.
 *
 * Nothing here publishes to production or touches apps/*; everything lives in
 * the local data directory (var/media-studio, gitignored).
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildDecisionRows } from './media-v3-qa.mjs';
import { formatSourcesFromMetadata } from './media-v3-core.mjs';

export const STUDIO_VERSION = '1.0.0';

export function defaultDataDir(root) {
  return path.join(root, 'var', 'media-studio');
}

/** Locate the existing QA pack (external archive or a previous local import). */
export function resolvePilotSourceDir(root) {
  const candidates = [
    process.env.MEDIA_STUDIO_PILOT_DIR,
    path.resolve(root, '..', 'daibilet-media-v3-qa', 'pilot-1-final'),
    path.resolve(root, '..', '..', 'daibilet-media-v3-qa', 'pilot-1-final'),
    path.join(defaultDataDir(root), 'pilot'),
  ].filter(Boolean);
  return candidates.find((dir) => dir && fs.existsSync(path.join(dir, 'recalc.json'))) || null;
}

const PILOT_FILES = [
  'recalc.json',
  'results.json',
  'pilot-input.json',
  'coverage.json',
  'funnel.json',
  'decisions.json',
  'decisions.csv',
  'manifest.sha256',
  'contact-sheets.html',
];

/** Copy the QA pack into the studio data dir (idempotent; previews are copied once). */
export function importPilotPack({ sourceDir, destDir }) {
  const pilotDir = path.join(destDir, 'pilot');
  fs.mkdirSync(path.join(pilotDir, 'previews'), { recursive: true });
  const copied = [];
  for (const file of PILOT_FILES) {
    const from = path.join(sourceDir, file);
    if (!fs.existsSync(from)) continue;
    fs.copyFileSync(from, path.join(pilotDir, file));
    copied.push(file);
  }
  const srcPreviews = path.join(sourceDir, 'previews');
  let previews = 0;
  if (fs.existsSync(srcPreviews)) {
    for (const entry of fs.readdirSync(srcPreviews)) {
      const from = path.join(srcPreviews, entry);
      const to = path.join(pilotDir, 'previews', entry);
      if (!fs.existsSync(to)) {
        fs.copyFileSync(from, to);
        previews += 1;
      }
    }
  }
  const meta = {
    source: sourceDir,
    imported_at: new Date().toISOString(),
    files: copied,
    previews_copied: previews,
    previews_total: fs.readdirSync(path.join(pilotDir, 'previews')).length,
  };
  fs.writeFileSync(path.join(pilotDir, 'import.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  return meta;
}

/* ------------------------------------------------------------------ */
/* Pilot model                                                         */
/* ------------------------------------------------------------------ */

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function bucketOf(kept) {
  const pub = {};
  for (const candidate of kept || []) {
    pub[candidate.publication_status] = (pub[candidate.publication_status] || 0) + 1;
  }
  if (pub.READY_FOR_QA || pub.ACCEPTED) return 'ready';
  if (pub.REVIEW) return 'review_only';
  return 'none';
}

/** Load the pilot snapshot: one entry per PDP with address/coords/description. */
export function loadPilot(pilotDir) {
  const recalc = readJson(path.join(pilotDir, 'recalc.json'), []);
  const input = readJson(path.join(pilotDir, 'pilot-input.json'), []);
  const coverage = readJson(path.join(pilotDir, 'coverage.json'), null);
  const funnel = readJson(path.join(pilotDir, 'funnel.json'), null);
  const meta = readJson(path.join(pilotDir, 'import.json'), null);
  const byId = new Map(input.map((row) => [row.sourceKey || row.id, row]));
  const places = recalc.map((result) => {
    const raw = byId.get(result.place.id) || {};
    const kept = result.kept || [];
    return {
      id: result.place.id,
      name: result.place.name,
      city: result.place.city || '',
      address: raw.address || '',
      lat: result.place.lat ?? null,
      lon: result.place.lon ?? null,
      placeType: result.place.placeType || '',
      placeSubtype: result.place.placeSubtype || '',
      description: result.place.description || raw.description || '',
      wikidata: result.wikidata || null,
      profile: result.profile || 'gallery',
      bucket: bucketOf(kept),
      candidates: kept.map((candidate) => ({
        id: candidate.id,
        original_id: candidate.original_id || candidate.id,
        source: candidate.source || '',
        provider: candidate.provider || candidate.source || '',
        found_by: candidate.found_by || [candidate.source],
        title: candidate.title || '',
        author: candidate.author || '',
        license: candidate.license || {},
        license_decision: candidate.license_decision || '',
        identity_status: candidate.identity_status || '',
        identity_score: candidate.identity_score ?? 0,
        identity_reasons: candidate.identity_reasons || [],
        quality_status: candidate.quality_status || '',
        quality_reasons: candidate.quality_reasons || [],
        publication_status: candidate.publication_status || '',
        historical: Boolean(candidate.historical),
        width: candidate.width || 0,
        height: candidate.height || 0,
        landingUrl: candidate.landingUrl || '',
        originalUrl: candidate.originalUrl || candidate.directUrl || '',
        previewUrl: candidate.directUrl || '',
      })),
    };
  });
  return { meta, coverage, funnel, places };
}

/* ------------------------------------------------------------------ */
/* State: decisions, assignments, settings                             */
/* ------------------------------------------------------------------ */

export function emptyState() {
  return {
    version: 1,
    decisions: {},
    assignments: {},
    settings: { disabledProviders: [] },
    updated_at: null,
  };
}

export function loadState(file) {
  const state = readJson(file, null);
  if (!state) return emptyState();
  return {
    ...emptyState(),
    ...state,
    decisions: state.decisions || {},
    assignments: state.assignments || {},
  };
}

export function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  state.updated_at = new Date().toISOString();
  fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  return state;
}

const ALLOWED_DECISIONS = new Set(['ACCEPTED', 'REJECTED', 'HOLD', '']);

/** Record one editorial decision (ACCEPTED / REJECTED / HOLD / '' to clear). */
export function setDecision(file, { candidateId, placeId, qaDecision, note }) {
  const decision = String(qaDecision || '').toUpperCase();
  if (!ALLOWED_DECISIONS.has(decision)) throw new Error(`Bad qa_decision: ${qaDecision}`);
  const state = loadState(file);
  if (!candidateId) throw new Error('candidateId is required');
  if (!decision && !note) {
    delete state.decisions[candidateId];
  } else {
    state.decisions[candidateId] = {
      qa_decision: decision,
      qa_note: String(note || ''),
      place_id: placeId || '',
      updated_at: new Date().toISOString(),
    };
  }
  return saveState(file, state);
}

export function setAssignment(file, { candidateId, purpose }) {
  const state = loadState(file);
  const allowed = new Set(['hero', 'gallery', '']);
  if (!allowed.has(purpose || '')) throw new Error(`Bad purpose: ${purpose}`);
  if (purpose) state.assignments[candidateId] = purpose;
  else delete state.assignments[candidateId];
  return saveState(file, state);
}

export function setSettings(file, patch = {}) {
  const state = loadState(file);
  state.settings = { ...state.settings, ...patch };
  return saveState(file, state);
}

/* ------------------------------------------------------------------ */
/* Progress and exports                                                */
/* ------------------------------------------------------------------ */

/** Acceptance progress per PDP and per candidate. */
export function buildProgress(places, state) {
  let placesComplete = 0;
  let placesPartial = 0;
  let placesUntouched = 0;
  let candidatesTotal = 0;
  let eligible = 0;
  let accepted = 0;
  let rejected = 0;
  let held = 0;
  let pending = 0;
  const perPlace = {};
  for (const place of places) {
    let decided = 0;
    for (const candidate of place.candidates || []) {
      candidatesTotal += 1;
      if (candidate.license_decision === 'ALLOW' && candidate.quality_status === 'PASS') eligible += 1;
      const decision = state.decisions[candidate.id]?.qa_decision || '';
      if (decision === 'ACCEPTED') accepted += 1;
      else if (decision === 'REJECTED') rejected += 1;
      else if (decision === 'HOLD') held += 1;
      else pending += 1;
      if (decision) decided += 1;
    }
    const total = (place.candidates || []).length;
    if (!total) {
      placesUntouched += 1;
      perPlace[place.id] = { total: 0, decided: 0, status: 'none' };
      continue;
    }
    const status = decided === 0 ? 'untouched' : decided >= total ? 'complete' : 'partial';
    if (status === 'complete') placesComplete += 1;
    else if (status === 'partial') placesPartial += 1;
    else placesUntouched += 1;
    perPlace[place.id] = { total, decided, status };
  }
  return {
    places_total: places.length,
    places_complete: placesComplete,
    places_partial: placesPartial,
    places_untouched: placesUntouched,
    candidates_total: candidatesTotal,
    candidates_eligible: eligible,
    accepted,
    rejected,
    held,
    pending,
    per_place: perPlace,
  };
}

/** Decision rows in the QA pack format with the studio decisions applied. */
export function buildStudioDecisionRows(places, state) {
  const results = places.map((place) => ({
    place: { id: place.id, name: place.name, city: place.city },
    kept: place.candidates,
  }));
  const rows = buildDecisionRows(results, {
    addressByPlaceId: Object.fromEntries(places.map((p) => [p.id, p.address])),
  });
  for (const row of rows) {
    const decision = state.decisions[row.candidate_id];
    if (decision) {
      row.qa_decision = decision.qa_decision || '';
      row.qa_note = decision.qa_note || '';
    }
  }
  return rows;
}

/** decisions.csv text (same columns as the QA pack decisions.csv). */
export function decisionsCsv(rows) {
  const columns = Object.keys(rows[0] || { place_id: '' });
  const escape = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  return [
    columns.join(','),
    ...rows.map((row) => columns.map((column) => escape(row[column])).join(',')),
  ].join('\n');
}

/** SOURCES.md lines for the accepted candidates (grouped by PDP). */
export function exportSourcesMarkdown(places, state, { limitPerPlace = 5 } = {}) {
  const blocks = [];
  for (const place of places) {
    const accepted = (place.candidates || []).filter(
      (c) => state.decisions[c.id]?.qa_decision === 'ACCEPTED',
    );
    if (!accepted.length) continue;
    const records = accepted.slice(0, limitPerPlace).map((c) => ({
      title: c.title,
      author: c.author,
      landing_url: c.landingUrl,
      license_label: c.license?.label || '',
      license_version: c.license?.version || '',
    }));
    const slug = String(place.id).replace(/^pdp:/, '').slice(0, 24);
    blocks.push(
      `## ${place.name} (${place.city})\n\n${formatSourcesFromMetadata(records, { slug, limit: limitPerPlace })}`,
    );
  }
  return `# SOURCES.md (accepted in Media Studio, ${new Date().toISOString().slice(0, 10)})\n\n${blocks.join('\n\n')}\n`;
}

/** Archive of accepted candidates with full attribution and decisions. */
export function acceptedArchive(places, state) {
  const items = [];
  for (const place of places) {
    for (const c of place.candidates || []) {
      const decision = state.decisions[c.id];
      if (!decision || decision.qa_decision !== 'ACCEPTED') continue;
      items.push({
        place_id: place.id,
        place_name: place.name,
        city: place.city,
        address: place.address,
        lat: place.lat,
        lon: place.lon,
        candidate_id: c.id,
        purpose: state.assignments[c.id] || '',
        source: c.source,
        title: c.title,
        author: c.author,
        license: c.license,
        license_decision: c.license_decision,
        identity_status: c.identity_status,
        identity_score: c.identity_score,
        identity_reasons: c.identity_reasons,
        quality_status: c.quality_status,
        landing_url: c.landingUrl,
        original_file_url: c.originalUrl,
        qa_decision: decision.qa_decision,
        qa_note: decision.qa_note,
        decided_at: decision.updated_at,
      });
    }
  }
  return { generated_at: new Date().toISOString(), count: items.length, items };
}




