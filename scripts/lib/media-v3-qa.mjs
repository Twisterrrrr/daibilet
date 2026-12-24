/**
 * MEDIA.OPEN-SEARCH.V3 QA helpers: offline recalculation of saved pilot
 * results with the current gates (READY_FOR_QA semantics), funnel and coverage
 * metrics, decision table and QA contact sheets.
 *
 * No network calls here: everything works on saved results.json / pilot input.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { evaluateAll } from './media-v3-core.mjs';

export function countBy(list, key) {
  const out = {};
  for (const item of list || []) {
    const value = item[key] || 'none';
    out[value] = (out[value] || 0) + 1;
  }
  return out;
}

/**
 * Re-evaluate every saved candidate with the current core gates.
 * Returns a new results array; original fields are kept, `evaluated` is
 * re-evaluated and `kept` is recomputed from the saved evaluated candidates.
 */
export function recalculateResults(results) {
  return (results || []).map((result) => {
    const profile = result.profile || 'gallery';
    const threshold = result.threshold ?? 40;
    const source =
      result.evaluated && result.evaluated.length ? result.evaluated : result.stored || [];
    const { evaluated, kept } = evaluateAll(source, result.place, profile, threshold);
    return { ...result, profile, threshold, evaluated, kept, stored: kept };
  });
}

/** Pipeline funnel with an explicit denominator for every stage. */
export function computeFunnel(results, options = {}) {
  const raw =
    Number.isFinite(options.providerEmissions)
      ? options.providerEmissions
      : results.reduce((n, r) => n + (r.rawTotal || 0), 0);
  const evaluated = results.reduce((n, r) => n + (r.evaluated?.length || 0), 0);
  const kept = results.reduce((n, r) => n + (r.kept?.length || 0), 0);
  return {
    provider_emissions: raw,
    unique_after_dedupe: evaluated,
    dedupe_removed: raw - evaluated,
    kept_after_identity_threshold: kept,
    filtered_out_by_identity_or_threshold: evaluated - kept,
  };
}

/** PDP coverage: ready / review-only / none, by city, by type, modern vs historical. */
export function computeCoverage(results) {
  const cities = {};
  const types = {};
  const providerPlaces = new Map();
  let ready = 0;
  let reviewOnly = 0;
  let none = 0;
  let readyCandidates = 0;
  let reviewCandidates = 0;
  let eligibleCandidates = 0;
  let eligibleReady = 0;
  let eligibleProbable = 0;
  let modernCandidates = 0;
  let historicalCandidates = 0;
  let modernPlaces = 0;
  let historicalPlaces = 0;

  const bump = (map, key) => {
    if (!map[key]) map[key] = { places: 0, ready: 0, review_only: 0, none: 0 };
    return map[key];
  };

  for (const result of results || []) {
    const kept = result.kept || [];
    const pub = countBy(kept, 'publication_status');
    const hasReady = (pub.READY_FOR_QA || 0) > 0;
    const hasReview = (pub.REVIEW || 0) > 0;
    const bucket = hasReady ? 'ready' : hasReview ? 'review_only' : 'none';
    if (bucket === 'ready') ready += 1;
    else if (bucket === 'review_only') reviewOnly += 1;
    else none += 1;
    readyCandidates += pub.READY_FOR_QA || 0;
    reviewCandidates += pub.REVIEW || 0;

    const cityEntry = bump(cities, result.place.city || 'unknown');
    cityEntry.places += 1;
    cityEntry[bucket] += 1;
    const typeEntry = bump(types, result.place.placeType || 'UNKNOWN');
    typeEntry.places += 1;
    typeEntry[bucket] += 1;

    const historical = kept.filter((c) => c.historical);
    const modern = kept.filter((c) => !c.historical);
    historicalCandidates += historical.length;
    modernCandidates += modern.length;
    if (historical.length) historicalPlaces += 1;
    if (modern.length) modernPlaces += 1;

    for (const candidate of kept) {
      if (candidate.license_decision === 'ALLOW' && candidate.quality_status === 'PASS') {
        eligibleCandidates += 1;
        if (candidate.identity_status === 'MATCH') eligibleReady += 1;
        else if (candidate.identity_status === 'PROBABLE') eligibleProbable += 1;
      }
      const sources = candidate.found_by?.length ? candidate.found_by : [candidate.source];
      for (const source of sources) {
        if (!providerPlaces.has(source)) providerPlaces.set(source, new Set());
        providerPlaces.get(source).add(result.place.id);
      }
    }
  }

  return {
    places_total: (results || []).length,
    places_ready_for_qa: ready,
    places_review_only: reviewOnly,
    places_without_usable_candidates: none,
    ready_for_qa_candidates: readyCandidates,
    review_candidates: reviewCandidates,
    eligible_candidates_allow_pass: eligibleCandidates,
    eligible_ready_for_qa_match: eligibleReady,
    eligible_probable_review: eligibleProbable,
    modern: { places: modernPlaces, candidates: modernCandidates },
    historical: { places: historicalPlaces, candidates: historicalCandidates },
    by_city: cities,
    by_type: types,
    provider_unique_places: Object.fromEntries(
      [...providerPlaces.entries()].map(([source, set]) => [source, set.size]),
    ),
  };
}

/** One decision row per kept candidate, grouped by PDP. */
export function buildDecisionRows(results, { addressByPlaceId = {} } = {}) {
  const rows = [];
  for (const result of results || []) {
    const place = result.place;
    for (const candidate of result.kept || []) {
      rows.push({
        place_id: place.id,
        place_name: place.name,
        city: place.city || '',
        address: addressByPlaceId[place.id] || place.address || '',
        lat: place.lat ?? '',
        lon: place.lon ?? '',
        candidate_id: candidate.id,
        original_id: candidate.original_id || candidate.id,
        source: candidate.source || '',
        found_by: (candidate.found_by || [candidate.source]).join('+'),
        title: candidate.title || '',
        author: candidate.author || '',
        license: candidate.license?.label || '',
        license_url: candidate.license?.url || '',
        landing_url: candidate.landingUrl || '',
        original_file_url: candidate.originalUrl || candidate.directUrl || '',
        license_decision: candidate.license_decision || '',
        identity_status: candidate.identity_status || '',
        identity_score: candidate.identity_score ?? '',
        identity_basis: (candidate.identity_reasons || []).join('; '),
        quality_status: candidate.quality_status || '',
        quality_reasons: (candidate.quality_reasons || []).join('; '),
        auto_status: candidate.publication_status || '',
        qa_decision: '',
        qa_note: '',
      });
    }
  }
  return rows;
}

/** Write the decision table as CSV and JSON. */
export function writeDecisionTable(dir, rows) {
  fs.mkdirSync(dir, { recursive: true });
  const columns = Object.keys(rows[0] || { place_id: '' });
  const escape = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const csv = [
    columns.join(','),
    ...rows.map((row) => columns.map((column) => escape(row[column])).join(',')),
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'decisions.csv'), `${csv}\n`, 'utf8');
  fs.writeFileSync(path.join(dir, 'decisions.json'), `${JSON.stringify(rows, null, 1)}\n`, 'utf8');
  return { csv: path.join(dir, 'decisions.csv'), json: path.join(dir, 'decisions.json') };
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Write sha256 manifest for every file under dir (relative paths). */
export function writeManifest(dir, name = 'manifest.sha256') {
  const lines = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name !== name) {
        lines.push(`${sha256File(full)}  ${path.relative(dir, full).replace(/\\/g, '/')}`);
      }
    }
  };
  walk(dir);
  lines.sort();
  fs.writeFileSync(path.join(dir, name), `${lines.join('\n')}\n`, 'utf8');
  return lines.length;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * QA contact sheets grouped by PDP (not by provider). Each card carries the
 * object title, city, address, coordinates, candidate id, source, license and
 * the identity basis. Previews are local files when available.
 */
export function renderQaContactSheets(results, options = {}) {
  const {
    addressByPlaceId = {},
    previewFor = () => null,
    generatedAt = new Date().toISOString(),
  } = options;
  const parts = [];
  parts.push('<!doctype html><html lang="ru"><head><meta charset="utf-8">');
  parts.push('<title>MEDIA.OPEN-SEARCH.V3 QA contact sheets</title>');
  parts.push(
    '<style>body{font-family:system-ui,sans-serif;margin:24px;background:#f8fafc;color:#0f172a}' +
      'h1{font-size:22px}h2{font-size:18px;margin:30px 0 4px}h2 small{color:#64748b;font-weight:400}' +
      '.placemeta{color:#475569;font-size:13px;margin-bottom:8px}' +
      '.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}' +
      '.card{margin:0;background:#fff;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden}' +
      '.card img{display:block;width:100%;height:170px;object-fit:cover;background:#e2e8f0}' +
      '.card figcaption{padding:8px;font-size:12px;line-height:1.4}' +
      '.badge{display:inline-block;padding:2px 6px;border-radius:4px;font-weight:600;margin-bottom:4px}' +
      '.ready_for_qa .badge{background:#dbeafe;color:#1e40af}.accepted .badge{background:#dcfce7;color:#166534}' +
      '.review .badge{background:#fef9c3;color:#854d0e}.hold .badge{background:#e0e7ff;color:#3730a3}' +
      '.rejected .badge{background:#fee2e2;color:#991b1b}.title{font-weight:600}' +
      '.meta{color:#64748b}.cid{font-family:ui-monospace,monospace;font-size:11px;color:#334155}' +
      '</style></head><body>',
  );
  parts.push('<h1>MEDIA.OPEN-SEARCH.V3: QA contact sheets (visual acceptance, grouped by PDP)</h1>');
  parts.push(
    `<p>${escapeHtml(generatedAt)} | READY_FOR_QA = automatic recommendation, ACCEPTED is assigned only after independent QA review</p>`,
  );

  for (const result of results || []) {
    const place = result.place || {};
    const shown = (result.kept || []).filter((c) =>
      ['READY_FOR_QA', 'ACCEPTED', 'REVIEW'].includes(c.publication_status),
    );
    if (!shown.length) continue;
    const address = addressByPlaceId[place.id] || place.address || '';
    const coords =
      Number.isFinite(Number(place.lat)) && Number.isFinite(Number(place.lon))
        ? `${Number(place.lat).toFixed(5)}, ${Number(place.lon).toFixed(5)}`
        : 'no coordinates';
    parts.push(
      `<section><h2>${escapeHtml(place.name)} <small>${escapeHtml(place.city || '')}${
        result.wikidata?.qid ? ` | Wikidata ${escapeHtml(result.wikidata.qid)}` : ''
      }</small></h2>` +
        `<div class="placemeta">${escapeHtml(place.id)} | ${escapeHtml(place.placeType || '')}${
          place.placeSubtype ? `/${escapeHtml(place.placeSubtype)}` : ''
        } | ${escapeHtml(address || 'address not specified')} | ${escapeHtml(coords)} | profile: ${escapeHtml(result.profile || '')}</div>` +
        '<div class="grid">',
    );
    for (const c of shown) {
      const preview = previewFor(c);
      const imgSrc = preview || c.directUrl || '';
      const basis = (c.identity_reasons || []).join('; ');
      parts.push(
        `<figure class="card ${String(c.publication_status).toLowerCase()}">` +
          `<img loading="lazy" src="${escapeHtml(imgSrc)}" alt="">` +
          `<figcaption><div class="badge">${escapeHtml(
            `${c.publication_status} | license ${c.license_decision} | identity ${c.identity_status} | quality ${c.quality_status}`,
          )}</div>` +
          `<div class="title">${escapeHtml(c.title || '')}</div>` +
          `<div class="cid">${escapeHtml(c.id || '')}</div>` +
          `<div class="meta">${escapeHtml(c.provider || c.source)}${(c.found_by || []).length > 1 ? ` (found by: ${escapeHtml(c.found_by.join(', '))})` : ''}</div>` +
          `<div class="meta">License: ${escapeHtml(c.license?.label || '')}${c.license?.url ? ` - <a href="${escapeHtml(c.license.url)}" target="_blank" rel="noopener">terms</a>` : ''}</div>` +
          `<div class="meta">Author: ${escapeHtml(c.author || 'unknown')}</div>` +
          `<div class="meta">Basis: ${escapeHtml(basis || 'n/a')} (score ${escapeHtml(c.identity_score ?? '')})</div>` +
          `<div class="meta"><a href="${escapeHtml(c.landingUrl || '')}" target="_blank" rel="noopener">source page</a>` +
          `${c.originalUrl || c.directUrl ? ` | <a href="${escapeHtml(c.originalUrl || c.directUrl)}" target="_blank" rel="noopener">original file</a>` : ''}</div>` +
          `</figcaption></figure>`,
      );
    }
    parts.push('</div></section>');
  }
  parts.push('</body></html>');
  return parts.join('\n');
}



