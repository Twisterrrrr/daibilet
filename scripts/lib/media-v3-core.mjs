/**
 * MEDIA.OPEN-SEARCH.V3 core: independent statuses, search profiles, query
 * generation, identity / quality / publication gates, dedupe keys and
 * attribution records.
 *
 * Legal suitability (license_decision = ALLOW) is NOT publication permission.
 * A candidate reaches publication_status ACCEPTED only when license is ALLOW,
 * identity is MATCH (structured evidence, not just text/geo similarity) and
 * quality is PASS for the requested profile.
 */

/* ------------------------------------------------------------------ */
/* Status vocabularies                                                 */
/* ------------------------------------------------------------------ */

export const LICENSE_DECISIONS = ['ALLOW', 'REVIEW', 'BLOCK', 'HOLD'];
export const IDENTITY_STATUSES = ['MATCH', 'PROBABLE', 'UNKNOWN', 'MISMATCH'];
export const QUALITY_STATUSES = ['PASS', 'REVIEW', 'FAIL'];
export const PUBLICATION_STATUSES = ['ACCEPTED', 'REVIEW', 'HOLD', 'REJECTED'];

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
    return {
      status: 'MATCH',
      score: 95,
      reasons: ['structured match: Commons category bound to the Wikidata item'],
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

/** ACCEPTED = ALLOW + identity MATCH + quality PASS. Never auto-published. */
export function publicationStatus({
  license_decision: license,
  identity_status: identity,
  quality_status: quality,
}) {
  if (license === 'BLOCK') return 'REJECTED';
  if (license === 'HOLD') return 'HOLD';
  if (quality === 'FAIL') return 'REJECTED';
  if (identity === 'MISMATCH') return 'REJECTED';
  if (license === 'ALLOW' && identity === 'MATCH' && quality === 'PASS') return 'ACCEPTED';
  return 'REVIEW';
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



