/**
 * MEDIA.OPEN-SEARCH.V3 core: independent statuses, search profiles, query
 * generation, identity / quality / publication gates, dedupe keys and
 * attribution records.
 *
 * Legal suitability (license_decision = ALLOW) is NOT publication permission.
 * The automatic pipeline stops at publication_status READY_FOR_QA (ALLOW +
 * identity MATCH + quality PASS). ACCEPTED is assigned only from an external
 * QA decision (qa_decision), never automatically.
 */
import { licenseDecision as defaultLicenseDecision } from './media-source-registry.mjs';

/* ------------------------------------------------------------------ */
/* Status vocabularies                                                 */
/* ------------------------------------------------------------------ */

export const LICENSE_DECISIONS = ['ALLOW', 'REVIEW', 'BLOCK', 'HOLD'];
export const IDENTITY_STATUSES = ['MATCH', 'PROBABLE', 'UNKNOWN', 'MISMATCH'];
export const QUALITY_STATUSES = ['PASS', 'REVIEW', 'FAIL'];
export const PUBLICATION_STATUSES = ['READY_FOR_QA', 'REVIEW', 'HOLD', 'REJECTED', 'ACCEPTED'];

/** Sources that illustrate a topic but are never a photo of a concrete place. */
export const STOCK_SOURCES = new Set(['unsplash', 'pexels', 'pixabay']);

/* ------------------------------------------------------------------ */
/* Russian -> Latin transliteration (name queries for EN-only APIs)    */
/* ------------------------------------------------------------------ */

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
  й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
  у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y',
  ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Transliterate cyrillic text to latin (lowercase, keeps punctuation). */
export function transliterate(text) {
  let out = '';
  for (const char of String(text || '')) {
    const lower = char.toLowerCase();
    if (Object.hasOwn(TRANSLIT, lower)) {
      const latin = TRANSLIT[lower];
      out += char === lower ? latin : latin.charAt(0).toUpperCase() + latin.slice(1);
    } else {
      out += char;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/* ------------------------------------------------------------------ */
/* Query generation from a structured PDP / place                      */
/* ------------------------------------------------------------------ */

const TYPE_LABELS = {
  ARCHITECTURE: 'архитектура здание',
  MUSEUM: 'музей',
  PARK: 'парк',
  MONUMENT: 'памятник монумент',
  THEATRE: 'театр',
  TEMPLE: 'храм собор',
  NATURE: 'природа',
  PIER: 'причал набережная',
  SHIP: 'теплоход корабль',
  EMBANKMENT: 'набережная',
  STREET: 'улица',
};

/** Normalize a place name for substring matching. */
export function normalizeName(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Build the query set for one place / PDP. English variants are only used when
 * they come from structured data (englishName / aliases), never invented.
 *
 * Returns [{ kind, text, script }] with script = 'cyrillic' | 'latin'.
 */
export function buildPlaceQueries(place = {}) {
  const queries = [];
  const seen = new Set();
  const push = (kind, text, script) => {
    const value = String(text || '').replace(/\s+/g, ' ').trim();
    if (!value) return;
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    queries.push({ kind, text: value, script: script || (hasCyrillic(value) ? 'cyrillic' : 'latin') });
  };
  const name = String(place.name || '').trim();
  const city = String(place.city || '').trim();
  const aliases = Array.isArray(place.aliases) ? place.aliases : [];
  const historical = Array.isArray(place.historicalNames) ? place.historicalNames : [];
  const english = String(place.englishName || '').trim();

  if (name) {
    push('name', name);
    if (city) push('name_city', `${name} ${city}`);
    const latin = transliterate(name);
    if (latin && latin.toLowerCase() !== name.toLowerCase()) {
      push('translit', latin);
      if (city) push('translit_city', `${latin} ${transliterate(city)}`);
    }
    const typeLabel = TYPE_LABELS[String(place.placeType || '').toUpperCase()]
      || TYPE_LABELS[String(place.placeSubtype || '').toUpperCase()];
    if (typeLabel) push('name_type', `${name} ${typeLabel}`);
  }
  if (english) push('english', english);
  for (const alias of aliases) {
    push('alias', alias);
    if (city) push('alias_city', `${alias} ${city}`);
  }
  for (const old of historical) {
    push('historical', old);
    if (city) push('historical_city', `${old} ${city}`);
  }
  return queries;
}

export function hasCyrillic(text) {
  return /[а-яё]/i.test(String(text || ''));
}

/* ------------------------------------------------------------------ */
/* Identity status: text/geo similarity is never visual confirmation   */
/* ------------------------------------------------------------------ */

/** Great-circle distance in km between two {lat, lon} points. */
export function distanceKm(a, b) {
  if (!a || !b) return null;
  const lat1 = Number(a.lat ?? a.latitude);
  const lon1 = Number(a.lon ?? a.longitude);
  const lat2 = Number(b.lat ?? b.latitude);
  const lon2 = Number(b.lon ?? b.longitude);
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Identity verdict. MATCH requires a structured link (Wikidata P18 image or a
 * Commons category bound to the resolved Wikidata item). Text and geo signals
 * only ever produce PROBABLE / UNKNOWN, never MATCH.
 */
export function identifyCandidate(candidate, place = {}, options = {}) {
  const maxDistanceKm = options.maxDistanceKm || 50;
  const reasons = [];
  const source = String(candidate.source || '').toLowerCase();
  if (STOCK_SOURCES.has(source)) {
    return {
      status: 'MISMATCH',
      score: 0,
      reasons: ['stock photo illustrates a topic but is not a photo of this place'],
    };
  }
  const hint = candidate.identity_hint || '';
  if (hint === 'wikidata_p18') {
    return {
      status: 'MATCH',
      score: 100,
      reasons: ['structured match: Wikidata P18 image of the resolved item'],
    };
  }
  if (hint === 'commons_category') {
    // A Commons category bound to the item is a strong signal, but the category
    // can hold sub-objects and nearby sights: never MATCH without visual review.
    return {
      status: 'PROBABLE',
      score: 70,
      reasons: [
        'strong signal: Commons category bound to the Wikidata item (needs visual check)',
      ],
    };
  }

  const haystack = normalizeName(
    [candidate.title, candidate.description, (candidate.tags || []).join(' ')].join(' '),
  );
  const has = (needle) => Boolean(needle) && haystack.includes(needle);
  let score = 0;

  const name = normalizeName(place.name);
  if (has(name)) {
    score += 45;
    reasons.push('place name in title/description');
  }
  const latinName = normalizeName(transliterate(place.name || ''));
  if (latinName && latinName !== name && has(latinName)) {
    score += 35;
    reasons.push('transliterated name in title/description');
  }
  const english = normalizeName(place.englishName || '');
  if (english && has(english)) {
    score += 35;
    reasons.push('confirmed English name in title/description');
  }
  if (has(normalizeName(place.city || ''))) {
    score += 10;
    reasons.push('city name in title/description');
  }
  if (candidate.geo) {
    score += 15;
    reasons.push('geo search hit');
  }
  const dist = candidate.distance_km;
  if (Number.isFinite(dist)) {
    if (dist <= 1) score += 15;
    else if (dist <= 5) score += 10;
    else if (dist > maxDistanceKm) {
      return {
        status: 'MISMATCH',
        score: Math.max(0, score - 30),
        reasons: [...reasons, `geo distance ${dist.toFixed(1)} km exceeds ${maxDistanceKm} km`],
      };
    }
  }
  if (score >= 50) return { status: 'PROBABLE', score, reasons };
  return { status: 'UNKNOWN', score, reasons };
}

/* ------------------------------------------------------------------ */
/* Quality profiles                                                    */
/* ------------------------------------------------------------------ */

/**
 * Search profiles. Orientation and size gates differ per slot; unknown
 * dimensions are never PASS (in particular for hero).
 */
export const PROFILES = {
  hero: {
    minWidth: 1200,
    minHeight: 630,
    orientation: 'landscape',
    aspect: [1.5, 2.0],
    historical: 'reject',
    unknownSize: 'REVIEW',
  },
  gallery: {
    minWidth: 1000,
    minHeight: 600,
    orientation: 'any',
    aspect: null,
    historical: 'review',
    unknownSize: 'REVIEW',
  },
  article: {
    minWidth: 800,
    minHeight: 0,
    orientation: 'any',
    aspect: null,
    historical: 'allow',
    unknownSize: 'REVIEW',
  },
  historical: {
    minWidth: 600,
    minHeight: 0,
    orientation: 'any',
    aspect: null,
    historical: 'require',
    unknownSize: 'REVIEW',
  },
  card: {
    minWidth: 600,
    minHeight: 0,
    orientation: 'landscape',
    aspect: [1.2, 2.2],
    historical: 'review',
    unknownSize: 'REVIEW',
  },
};

export function getProfile(profileName) {
  const profile = PROFILES[String(profileName || 'card').toLowerCase()];
  if (!profile) {
    throw new Error(`Unknown profile: ${profileName}. Use ${Object.keys(PROFILES).join(', ')}`);
  }
  return profile;
}

/**
 * Quality verdict for a profile. Returns { status, reasons } where status is
 * PASS / REVIEW / FAIL.
 */
export function qualityStatus(candidate, profileName = 'card') {
  const profile = typeof profileName === 'string' ? getProfile(profileName) : profileName;
  const reasons = [];
  const isHistorical = Boolean(candidate.historical || candidate.is_historical);
  if (profile.historical === 'require' && !isHistorical) {
    return { status: 'FAIL', reasons: ['profile requires a historical photo'] };
  }
  if (isHistorical && profile.historical === 'reject') {
    return {
      status: 'FAIL',
      reasons: ['historical photo cannot represent the current look of the place'],
    };
  }
  if (isHistorical && profile.historical === 'review') {
    reasons.push('historical photo needs explicit marking');
  }
  const width = Number(candidate.width) || 0;
  const height = Number(candidate.height) || 0;
  if (!width || !height) {
    reasons.push('image dimensions unknown');
    return { status: profile.unknownSize || 'REVIEW', reasons };
  }
  if (width < profile.minWidth || height < profile.minHeight) {
    return { status: 'FAIL', reasons: [`too small: ${width}x${height}`] };
  }
  if (profile.orientation === 'landscape' && height >= width) {
    return { status: 'FAIL', reasons: [`not landscape: ${width}x${height}`] };
  }
  if (profile.aspect) {
    const ratio = width / height;
    if (ratio < profile.aspect[0] || ratio > profile.aspect[1]) {
      return {
        status: 'FAIL',
        reasons: [`aspect ${ratio.toFixed(2)} out of ${profile.aspect.join('-')}`],
      };
    }
  }
  return { status: reasons.length ? 'REVIEW' : 'PASS', reasons };
}

/* ------------------------------------------------------------------ */
/* Publication status                                                  */
/* ------------------------------------------------------------------ */

/**
 * Automatic recommendation. READY_FOR_QA = ALLOW + identity MATCH + quality
 * PASS; it means "ready for independent visual acceptance", not "accepted".
 * ACCEPTED is assigned only when an external QA decision is supplied
 * (`qa_decision: 'ACCEPTED'`), never by the automatic pipeline.
 */
export function publicationStatus({
  license_decision: license,
  identity_status: identity,
  quality_status: quality,
  qa_decision: qaDecision,
}) {
  if (qaDecision === 'ACCEPTED') {
    if (license === 'ALLOW' && identity !== 'MISMATCH' && quality !== 'FAIL') return 'ACCEPTED';
    return 'REVIEW';
  }
  if (qaDecision === 'REJECTED') return 'REJECTED';
  if (license === 'BLOCK') return 'REJECTED';
  if (license === 'HOLD') return 'HOLD';
  if (quality === 'FAIL') return 'REJECTED';
  if (identity === 'MISMATCH') return 'REJECTED';
  if (license === 'ALLOW' && identity === 'MATCH' && quality === 'PASS') return 'READY_FOR_QA';
  return 'REVIEW';
}

/* ------------------------------------------------------------------ */
/* Wikidata QID <-> Place binding check                                */
/* ------------------------------------------------------------------ */

/** Instance-of types that are never a physical place photo. */
export const BAD_INSTANCE_OF = new Set([
  'Q5', // human
  'Q43229', // organization
  'Q4830453', // business
  'Q163740', // nonprofit organization
  'Q783794', // company
  'Q3305213', // painting
  'Q1259759', //? generic work
]);

/**
 * Verify that a resolved Wikidata item really describes this place:
 * coordinates (when both sides have them) must be within maxDistanceKm, and the
 * name must match the label (ru/en) or be present in the place name; items that
 * are humans/organizations/works are rejected outright.
 *
 * Returns { ok, score, reasons }.
 */
export function verifyWikidataBinding(place = {}, wikidata = {}, options = {}) {
  const maxDistanceKm = options.maxDistanceKm || 25;
  const reasons = [];
  if (!wikidata || !wikidata.qid) return { ok: false, score: 0, reasons: ['no Wikidata item'] };
  for (const type of wikidata.instanceOf || []) {
    if (BAD_INSTANCE_OF.has(type)) {
      return { ok: false, score: 0, reasons: [`Wikidata item instance of ${type} is not a place`] };
    }
  }
  const placeName = normalizeName(place.name || '');
  const variantNames = [
    normalizeName(wikidata.labelRu || ''),
    normalizeName(wikidata.labelEn || ''),
    normalizeName(transliterate(place.name || '')),
    normalizeName(place.englishName || ''),
    ...(place.aliases || []).map(normalizeName),
  ].filter(Boolean);
  const nameMatches = variantNames.some(
    (variant) => variant && placeName && (variant === placeName || placeName.includes(variant) || variant.includes(placeName)),
  );
  let score = 0;
  if (nameMatches) {
    score += 50;
    reasons.push('Wikidata label matches the place name');
  }
  let distance = null;
  if (
    Number.isFinite(Number(place.lat)) &&
    Number.isFinite(Number(place.lon)) &&
    wikidata.coords &&
    Number.isFinite(Number(wikidata.coords.latitude)) &&
    Number.isFinite(Number(wikidata.coords.longitude))
  ) {
    distance = distanceKm(
      { lat: place.lat, lon: place.lon },
      { lat: wikidata.coords.latitude, lon: wikidata.coords.longitude },
    );
    if (distance !== null) {
      if (distance <= maxDistanceKm) {
        score += 50;
        reasons.push(`coordinates match (${distance.toFixed(1)} km)`);
      } else {
        return {
          ok: false,
          score: 0,
          reasons: [`coordinates ${distance.toFixed(1)} km away from the place`],
        };
      }
    }
  } else if (!nameMatches) {
    return { ok: false, score: 0, reasons: [...reasons, 'neither coordinates nor name confirm the item'] };
  }
  return { ok: score >= 50, score, reasons, distance_km: distance };
}

/* ------------------------------------------------------------------ */
/* Candidate evaluation (license + identity + quality + publication)   */
/* ------------------------------------------------------------------ */

function isHistoricalCandidate(candidate) {
  if (typeof candidate.historical === 'boolean') return candidate.historical;
  return candidate.source === 'pastvu' || candidate.source === 'loc';
}

/** Full V3 evaluation of one candidate: license / identity / quality / publication. */
export function evaluateCandidate(candidate, place, profileName = 'card', licenseDecisionFn) {
  const decide = licenseDecisionFn || defaultLicenseDecision;
  const license = decide(candidate.license?.label || candidate.license?.code || '');
  const enriched = { ...candidate, historical: isHistoricalCandidate(candidate) };
  const identity = identifyCandidate(enriched, place);
  const quality = qualityStatus(enriched, profileName);
  const publication = publicationStatus({
    license_decision: license.decision,
    identity_status: identity.status,
    quality_status: quality.status,
    qa_decision: enriched.qa_decision,
  });
  const attribution = buildAttribution(enriched, {
    checkedAt: new Date().toISOString().slice(0, 10),
    linkBasis:
      identity.status === 'MATCH'
        ? identity.reasons[0]
        : identity.status === 'PROBABLE'
          ? identity.reasons.join('; ')
          : '',
  });
  return {
    ...enriched,
    license_decision: license.decision,
    license_reason: license.reason,
    identity_status: identity.status,
    identity_score: identity.score,
    identity_reasons: identity.reasons,
    quality_status: quality.status,
    quality_reasons: quality.reasons,
    publication_status: publication,
    relevance_score: identity.score,
    attribution,
  };
}

/** Evaluate all candidates; drop MISMATCH and below-threshold UNKNOWN. */
export function evaluateAll(candidates, place, profileName = 'card', threshold = 40) {
  const evaluated = (candidates || []).map((candidate) =>
    evaluateCandidate(candidate, place, profileName),
  );
  const kept = evaluated.filter(
    (c) =>
      c.identity_status !== 'MISMATCH' &&
      (c.identity_status === 'MATCH' ||
        c.identity_status === 'PROBABLE' ||
        c.relevance_score >= threshold),
  );
  return { evaluated, kept };
}



/* ------------------------------------------------------------------ */
/* Dedupe keys                                                         */
/* ------------------------------------------------------------------ */

/** Normalize a URL for comparisons: drop scheme, www, tracking params, fragment. */
export function normalizeUrl(url) {
  return String(url || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[?#].*$/, '')
    .replace(/\/+$/, '');
}

function normalizeTitleForDedupe(title) {
  return normalizeName(String(title || '').replace(/\.(jpe?g|png|webp|tiff?)$/i, ''));
}

/**
 * Dedupe keys for one candidate. Title is only a secondary signal - the primary
 * keys are the original asset id and the canonical landing/file URLs. sha256 and
 * perceptual hash are attached when a local file was inspected.
 */
export function dedupeKeys(candidate) {
  const width = Number(candidate.width) || 0;
  const height = Number(candidate.height) || 0;
  return {
    originalId: String(candidate.original_id || candidate.id || '').trim(),
    canonicalUrl: normalizeUrl(candidate.landingUrl),
    fileUrl: normalizeUrl(candidate.originalUrl || candidate.directUrl),
    titleSize: `${normalizeTitleForDedupe(candidate.title)}|${width}x${height}`,
    sha256: candidate.sha256 || '',
    phash: candidate.phash || '',
  };
}

/**
 * Merge candidate lists keeping every discovery source. Two candidates merge
 * when they share the original id, canonical URL or normalized file URL; the
 * title+size key is only used as an additional signal together with a matching
 * author or source family.
 */
export function mergeCandidates(existing, incoming) {
  const merged = [...(existing || [])];
  for (const candidate of incoming || []) {
    const keys = dedupeKeys(candidate);
    const index = merged.findIndex((current) => {
      const other = dedupeKeys(current);
      if (keys.originalId && keys.originalId === other.originalId) return true;
      if (keys.canonicalUrl && keys.canonicalUrl === other.canonicalUrl) return true;
      if (keys.fileUrl && keys.fileUrl === other.fileUrl) return true;
      if (keys.sha256 && keys.sha256 === other.sha256) return true;
      if (keys.phash && keys.phash === other.phash) return true;
      const sameTitle = keys.titleSize === other.titleSize && keys.titleSize !== '|0x0';
      const sameAuthor =
        normalizeName(candidate.author || '') !== '' &&
        normalizeName(candidate.author || '') === normalizeName(current.author || '');
      return sameTitle && sameAuthor;
    });
    if (index === -1) {
      merged.push({ ...candidate, found_by: candidate.found_by || [candidate.source] });
    } else {
      const current = merged[index];
      const foundBy = new Set([...(current.found_by || [current.source]), candidate.source]);
      merged[index] = {
        ...current,
        found_by: [...foundBy],
        // keep the earliest structured identity hint and the better license label
        identity_hint: current.identity_hint || candidate.identity_hint,
        license: current.license || candidate.license,
      };
    }
  }
  return merged;
}

/* ------------------------------------------------------------------ */
/* Attribution and provenance                                          */
/* ------------------------------------------------------------------ */

/**
 * Attribution record for one candidate (stored in pilot/report JSON and used to
 * generate SOURCES.md). Nothing here publishes a photo automatically.
 */
export function buildAttribution(candidate, context = {}) {
  const license = candidate.license || {};
  return {
    author: candidate.author || '',
    title: candidate.title || '',
    original_id: candidate.original_id || candidate.id || '',
    landing_url: candidate.landingUrl || '',
    original_file_url: candidate.originalUrl || candidate.directUrl || '',
    license_label: license.label || '',
    license_version: license.version || '',
    license_url: license.url || '',
    checked_at: context.checkedAt || candidate.checked_at || new Date().toISOString().slice(0, 10),
    license_evidence_url: context.licenseEvidenceUrl || license.url || '',
    transformations: context.transformations || candidate.transformations || [],
    restrictions: context.restrictions || candidate.restrictions || [],
    link_basis: context.linkBasis || candidate.link_basis || '',
    found_by: candidate.found_by || [candidate.source],
  };
}

/** SOURCES.md bullet lines generated from structured attribution records. */
export function formatSourcesFromMetadata(records, { slug = '', limit = 20 } = {}) {
  return (records || [])
    .filter((record) => record && record.landing_url)
    .slice(0, limit)
    .map((record, index) => {
      const suffix = index === 0 ? '' : `-${index + 1}`;
      const file = `${slug || 'photo'}${suffix}.jpg`;
      const title = String(record.title || 'Untitled').replace(/[[\]]/g, '');
      const author = record.author ? `, author ${record.author}` : '';
      const license = `${record.license_label}${record.license_version ? ` ${record.license_version}` : ''}`;
      return `- \`${file}\` - [${title}](${record.landing_url})${author}, ${license}.`;
    })
    .join('\n');
}



