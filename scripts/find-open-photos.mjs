/**
 * Find open-license photos for a context (city hub, place card, blog article).
 *
 *   node scripts/find-open-photos.mjs "Ульяновск набережная Волги"
 *   node scripts/find-open-photos.mjs "Уфа, Гостиный двор" --lat 54.7351 --lon 55.9587
 *   node scripts/find-open-photos.mjs --context-file docs/drafts/article.md --limit 15
 *   node scripts/find-open-photos.mjs "Казань Кремль" --sources-md --slug kazan-kreml
 *   node scripts/find-open-photos.mjs --list-sources
 *
 * Cascade (default mode): providers run in data/media/media-source-registry.json
 * order (Wikimedia Commons -> Openverse -> Flickr -> PastVu -> Library of
 * Congress -> museums -> stock banks) and stop once --enough ALLOW candidates
 * are collected. Sources without an API are printed as the next manual step.
 * Pass --provider to search a fixed list instead of the cascade.
 *
 * Providers: commons (no key), openverse (no key, 10 searches/day anonymous),
 * pastvu (geosearch, no key, REVIEW), loc (Library of Congress, no key, REVIEW),
 * panoramax (geosearch, no key, REVIEW), archive (Internet Archive, no key),
 * flickr (FLICKR_API_KEY), europeana (EUROPEANA_API_KEY), pixabay
 * (PIXABAY_API_KEY), unsplash (UNSPLASH_ACCESS_KEY), pexels (PEXELS_API_KEY).
 *
 * License decisions come from data/media/license-policy.json. Only ALLOW
 * candidates are printed; REVIEW candidates require --include-review; BLOCK and
 * HOLD are always dropped.
 *
 * Output: markdown table (default), --json (full candidates), --sources-md
 * (SOURCES.md bullet lines), --out <file> (JSON to disk).
 * The tool only searches and ranks; download/convert stays a manual step
 * (see scripts/compress-card-images.mjs for the -card/-thumb pipeline).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSearchQueries,
  commonsGeoSearchUrl,
  commonsPrefixSearchUrl,
  commonsSearchUrl,
  formatSourcesMarkdown,
  licenseDecision,
  openverseSearchUrl,
  parseCommonsResponse,
  parseOpenverseResponse,
  parsePexelsResponse,
  parseUnsplashResponse,
  passesHeroGate,
  pexelsSearchUrl,
  rankCandidates,
  renderMarkdownTable,
  tokenize,
  unsplashSearchUrl,
} from './lib/open-photo-search.mjs';
import {
  archiveSearchUrl,
  europeanaSearchUrl,
  flickrSearchUrl,
  GEO_ONLY_PROVIDERS,
  locSearchUrl,
  panoramaxSearchUrl,
  parseArchiveResponse,
  parseEuropeanaResponse,
  parseFlickrResponse,
  parseLocResponse,
  parsePanoramaxResponse,
  parsePastVuResponse,
  parsePixabayResponse,
  pastvuSearchUrl,
  pixabaySearchUrl,
  PROVIDER_ENV_KEYS,
  providerForSource,
} from './lib/open-photo-providers.mjs';
import { buildCascade, listSources } from './lib/media-source-registry.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const USER_AGENT = 'DaibiletOpenPhotoFinder/1.0 (https://daibilet.ru; editorial image sourcing)';
const DEFAULT_ENOUGH = 6;

const HELP = `Usage: node scripts/find-open-photos.mjs [context...] [options]

Context:
  [context...]           Free-form text (place name, article title, description)
  --query <text>         Extra search query, repeatable, passed to providers first
  --context-file <path>  Read extra context from a text/markdown/json file

Place:
  --lat <deg> --lon <deg>  Coordinates for geosearch (Commons, PastVu, Panoramax, Flickr)
  --radius <meters>        Geosearch radius (default 10000; Panoramax uses 300m cap)

Cascade / providers:
  --provider <list>      Fixed provider list instead of the cascade. One of:
                         commons, openverse, flickr, pastvu, loc, panoramax,
                         archive, europeana, pixabay, unsplash, pexels
  --enough <n>           Cascade stops after n ALLOW candidates (default 6)
  --include-review       Also print REVIEW candidates (PastVu, Flickr Commons, ...)
  --list-sources         Print the media source registry (61 sources) and exit

Output:
  --limit <n>            Max candidates to print (default 12)
  --min-width <px>       Drop photos narrower than this (default 800; 0 = off)
  --hero                 Strict hero gate: >=800x600, horizontal, ratio 1.2-2.2
  --json                 Print candidates as JSON
  --sources-md           Print SOURCES.md bullet lines
  --slug <slug>          File-name stem for --sources-md (default: photo)
  --out <file>           Write candidates JSON to a file
  --help                 This message`;


function parseArgs(argv) {
  const flags = { queries: [], providers: null };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[(i += 1)];
    switch (arg) {
      case '--help':
      case '-h':
        flags.help = true;
        break;
      case '--query':
        flags.queries.push(next() || '');
        break;
      case '--context-file':
        flags.contextFile = next();
        break;
      case '--lat':
        flags.lat = Number(next());
        break;
      case '--lon':
        flags.lon = Number(next());
        break;
      case '--radius':
        flags.radius = Number(next());
        break;
      case '--provider':
        flags.providers = String(next() || '')
          .split(',')
          .map((p) => p.trim().toLowerCase())
          .filter(Boolean);
        break;
      case '--limit':
        flags.limit = Number(next());
        break;
      case '--min-width':
        flags.minWidth = Number(next());
        break;
      case '--slug':
        flags.slug = next();
        break;
      case '--out':
        flags.out = next();
        break;
      case '--hero':
        flags.hero = true;
        break;
      case '--json':
        flags.json = true;
        break;
      case '--sources-md':
        flags.sourcesMd = true;
        break;
      case '--include-review':
        flags.includeReview = true;
        break;
      case '--list-sources':
        flags.listSources = true;
        break;
      case '--enough':
        flags.enough = Number(next());
        break;
      default:
        if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
        positional.push(arg);
    }
  }
  flags.positional = positional;
  return flags;
}

async function loadEnvFile() {
  try {
    const { config } = await import('dotenv');
    config({ path: path.join(rootDir, '.env'), quiet: true });
  } catch {
    // dotenv is optional for key-less providers (commons, openverse)
  }
}

async function fetchJson(url, { headers = {}, timeoutMs = 20000, retries = 1 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }
      return await response.json();
    } catch (error) {
      const message = error?.message || String(error);
      const cause = error?.cause?.code || error?.cause?.message || '';
      lastError = new Error(message === 'fetch failed' && cause ? `fetch failed (${cause})` : message);
      // HTTP status errors are final; network hiccups get one more attempt.
      if (message.startsWith('HTTP ') || attempt === retries) break;
      await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
  throw lastError;
}

/** MediaWiki reports API failures as HTTP 200 with an `error` object. */
function apiErrorMessage(json) {
  if (!json || !json.error) return '';
  return [json.error.code, json.error.info].filter(Boolean).join(': ');
}

/**
 * Commons search cluster occasionally answers `cirrussearch-too-busy` under
 * load; that one is transient, so retry with a short backoff before failing.
 */
async function fetchCommonsJson(url, { retries = 2 } = {}) {
  let lastMessage = '';
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const json = await fetchJson(url);
    const message = apiErrorMessage(json);
    if (!message) return json;
    lastMessage = message;
    if (!message.includes('too-busy')) break;
    await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
  }
  throw new Error(lastMessage);
}

async function searchCommons({ queries, coords, limit }) {
  const candidates = [];
  const warnings = [];
  const tasks = [];
  if (queries[0]) {
    tasks.push(
      (async () => {
        const url = commonsSearchUrl({ query: queries[0], limit });
        try {
          const json = await fetchCommonsJson(url);
          candidates.push(...parseCommonsResponse(json));
        } catch (error) {
          const message = error?.message || String(error);
          if (!message.includes('too-busy')) throw error;
          // Full-text cluster is overloaded: fall back to title prefix search.
          const json = await fetchCommonsJson(commonsPrefixSearchUrl({ query: queries[0], limit }));
          candidates.push(...parseCommonsResponse(json));
          warnings.push(
            'commons full-text search is overloaded (cirrussearch-too-busy); used File: title prefix search',
          );
        }
      })(),
    );
  }
  if (coords) {
    const url = commonsGeoSearchUrl({
      lat: coords.lat,
      lon: coords.lon,
      radius: coords.radius,
      limit,
    });
    tasks.push(
      fetchCommonsJson(url).then((json) => {
        candidates.push(...parseCommonsResponse(json, { geo: true }));
      }),
    );
  }
  if (!tasks.length) return { candidates, warnings };
  const settled = await Promise.allSettled(tasks);
  settled
    .filter((result) => result.status === 'rejected')
    .forEach((result) => warnings.push(`commons request failed: ${result.reason?.message || result.reason}`));
  return { candidates, warnings };
}

async function searchOpenverse({ queries, limit }) {
  const warnings = [];
  if (!queries[0]) return { candidates: [], warnings };
  const token = process.env.OPENVERSE_TOKEN;
  const json = await fetchJson(openverseSearchUrl({ query: queries[0], limit }), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  return { candidates: parseOpenverseResponse(json), warnings };
}

async function searchUnsplash({ queries, limit }) {
  const key = process.env.UNSPLASH_ACCESS_KEY;
  if (!key) return { candidates: [], warnings: ['unsplash skipped: UNSPLASH_ACCESS_KEY is not set'] };
  if (!queries[0]) return { candidates: [], warnings: [] };
  const json = await fetchJson(unsplashSearchUrl({ query: queries[0], limit }), {
    headers: { Authorization: `Client-ID ${key}` },
  });
  return { candidates: parseUnsplashResponse(json), warnings: [] };
}

async function searchPexels({ queries, limit }) {
  const key = process.env.PEXELS_API_KEY;
  if (!key) return { candidates: [], warnings: ['pexels skipped: PEXELS_API_KEY is not set'] };
  if (!queries[0]) return { candidates: [], warnings: [] };
  const json = await fetchJson(pexelsSearchUrl({ query: queries[0], limit }), {
    headers: { Authorization: key },
  });
  return { candidates: parsePexelsResponse(json), warnings: [] };
}

async function searchFlickr({ queries, coords, limit }) {
  const key = process.env.FLICKR_API_KEY;
  if (!key) return { candidates: [], warnings: ['flickr skipped: FLICKR_API_KEY is not set'] };
  if (!queries[0] && !coords) return { candidates: [], warnings: [] };
  const json = await fetchJson(
    flickrSearchUrl({
      query: queries[0] || '',
      lat: coords?.lat,
      lon: coords?.lon,
      radiusKm: coords ? Math.max(1, Math.round((coords.radius || 10000) / 1000)) : undefined,
      limit,
      apiKey: key,
    }),
  );
  return { candidates: parseFlickrResponse(json), warnings: [] };
}

async function searchEuropeana({ queries, limit }) {
  const key = process.env.EUROPEANA_API_KEY;
  if (!key) return { candidates: [], warnings: ['europeana skipped: EUROPEANA_API_KEY is not set'] };
  if (!queries[0]) return { candidates: [], warnings: [] };
  const json = await fetchJson(europeanaSearchUrl({ query: queries[0], limit, apiKey: key }));
  return { candidates: parseEuropeanaResponse(json), warnings: [] };
}

async function searchPixabay({ queries, limit }) {
  const key = process.env.PIXABAY_API_KEY;
  if (!key) return { candidates: [], warnings: ['pixabay skipped: PIXABAY_API_KEY is not set'] };
  if (!queries[0]) return { candidates: [], warnings: [] };
  const json = await fetchJson(pixabaySearchUrl({ query: queries[0], limit, apiKey: key }));
  return { candidates: parsePixabayResponse(json), warnings: [] };
}

async function searchPastvu({ coords, limit }) {
  if (!coords) {
    return { candidates: [], warnings: ['pastvu skipped: needs --lat/--lon (geosearch only)'] };
  }
  const json = await fetchJson(pastvuSearchUrl({ lat: coords.lat, lon: coords.lon, limit }));
  return { candidates: parsePastVuResponse(json), warnings: [] };
}

async function searchLoc({ queries, limit }) {
  if (!queries[0]) return { candidates: [], warnings: [] };
  const json = await fetchJson(locSearchUrl({ query: queries[0], limit }));
  return { candidates: parseLocResponse(json), warnings: [] };
}

async function searchPanoramax({ coords, limit }) {
  if (!coords) {
    return { candidates: [], warnings: ['panoramax skipped: needs --lat/--lon (geosearch only)'] };
  }
  const json = await fetchJson(
    panoramaxSearchUrl({
      lat: coords.lat,
      lon: coords.lon,
      radius: Math.min(coords.radius || 300, 300),
      limit,
    }),
  );
  return { candidates: parsePanoramaxResponse(json), warnings: [] };
}

async function searchArchive({ queries, limit }) {
  if (!queries[0]) return { candidates: [], warnings: [] };
  const json = await fetchJson(archiveSearchUrl({ query: queries[0], limit }));
  return { candidates: parseArchiveResponse(json), warnings: [] };
}

const PROVIDERS = {
  commons: searchCommons,
  openverse: searchOpenverse,
  flickr: searchFlickr,
  pastvu: searchPastvu,
  loc: searchLoc,
  panoramax: searchPanoramax,
  archive: searchArchive,
  europeana: searchEuropeana,
  pixabay: searchPixabay,
  unsplash: searchUnsplash,
  pexels: searchPexels,
};

function readContextFile(file) {
  const absolute = path.isAbsolute(file) ? file : path.join(rootDir, file);
  const raw = fs.readFileSync(absolute, 'utf8');
  if (absolute.toLowerCase().endsWith('.json')) {
    try {
      const data = JSON.parse(raw);
      return [data.title, data.description, data.summary, (data.tags || []).join(' ')]
        .filter(Boolean)
        .join(' ');
    } catch {
      return raw;
    }
  }
  return raw.replace(/[#>*`_\[\]()!]/g, ' ').slice(0, 4000);
}

/** Markdown table of the whole media source registry (--list-sources). */
function renderRegistryTable(sources = listSources()) {
  const rows = sources.map(
    (source) =>
      `| ${source.source_id} | ${source.source_type} | ${source.priority} | ${source.cascade_step} | ${source.automation} | ${source.default_license_decision} | ${source.verification_status} | ${source.commercial_use} |`,
  );
  return [
    `Media source registry: ${sources.length} sources (data/media/media-source-registry.json)`,
    '| id | type | priority | cascade | automation | default | verification | commercial |',
    '|---|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

async function runProvider(name, { queries, coords, limit }) {
  try {
    const { candidates, warnings } = await PROVIDERS[name]({ queries, coords, limit });
    return { name, candidates, warnings };
  } catch (error) {
    return { name, candidates: [], warnings: [`${name} failed: ${error?.message || error}`] };
  }
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(HELP);
    return;
  }
  await loadEnvFile();

  if (flags.listSources) {
    console.log(renderRegistryTable());
    return;
  }

  const chunks = [...flags.positional];
  if (flags.contextFile) chunks.push(readContextFile(flags.contextFile));
  const context = chunks.join(' ').trim();
  const queries = buildSearchQueries(context, flags.queries);
  const hasCoords = Number.isFinite(flags.lat) && Number.isFinite(flags.lon);
  if (!queries.length && !hasCoords) {
    console.error('Nothing to search: pass context text, --query, or --lat/--lon.');
    console.error(HELP);
    process.exitCode = 1;
    return;
  }

  const coords = hasCoords ? { lat: flags.lat, lon: flags.lon, radius: flags.radius || 10000 } : null;
  const limit = flags.limit || 12;
  const minWidth = flags.minWidth === undefined ? 800 : flags.minWidth;
  const tokens = tokenize(context);
  const includeReview = Boolean(flags.includeReview);
  const perProviderLimit = Math.max(limit * 2, 20);
  const enough = Number.isFinite(flags.enough) && flags.enough > 0 ? flags.enough : DEFAULT_ENOUGH;

  const results = [];
  const manualNext = [];
  const skippedForKeys = [];
  const collected = [];
  const cascadeStepsUsed = [];

  const collect = async (name, step) => {
    const result = await runProvider(name, { queries, coords, limit: perProviderLimit });
    results.push({ ...result, step });
    collected.push(...result.candidates);
  };
  const rankedNow = () =>
    rankCandidates(collected, tokens, { minWidth, landscape: true, includeReview });
  const allowCount = () => rankedNow().filter((c) => c.decision === 'ALLOW').length;

  if (flags.providers && flags.providers.length) {
    for (const name of flags.providers) {
      if (!PROVIDERS[name]) {
        console.error(`Unknown provider ignored: ${name}`);
        continue;
      }
      await collect(name);
    }
  } else {
    // Cascade in registry order; stops as soon as enough ALLOW candidates
    // are collected, so a city hub does not pay for stock banks needlessly.
    for (const step of buildCascade()) {
      if (allowCount() >= enough) break;
      for (const source of step.sources) {
        if (allowCount() >= enough) break;
        const provider = providerForSource(source.source_id);
        if (!provider || !PROVIDERS[provider]) {
          manualNext.push(source);
          continue;
        }
        if (GEO_ONLY_PROVIDERS.has(provider) && !coords) continue;
        const keyEnv = PROVIDER_ENV_KEYS[provider];
        if (keyEnv && !process.env[keyEnv]) {
          skippedForKeys.push(`${provider} (${keyEnv})`);
          continue;
        }
        await collect(provider, step.step);
        if (!cascadeStepsUsed.includes(step.step)) cascadeStepsUsed.push(step.step);
      }
    }
  }

  const all = collected;
  const warnings = results.flatMap((result) => result.warnings);
  const licenseRejected = all.filter((c) => {
    const decision = licenseDecision(c.license?.label || c.license?.code || '');
    return (
      decision.decision === 'BLOCK' ||
      decision.decision === 'HOLD' ||
      (decision.decision === 'REVIEW' && !includeReview)
    );
  }).length;

  let ranked = rankedNow();
  if (flags.hero) {
    ranked = ranked.filter((c) => passesHeroGate(c));
  }
  const shown = ranked.slice(0, limit);

  if (flags.out) {
    const target = path.isAbsolute(flags.out) ? flags.out : path.join(rootDir, flags.out);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(shown, null, 2)}\n`, 'utf8');
  }

  if (flags.json) {
    console.log(JSON.stringify(shown, null, 2));
    return;
  }
  if (flags.sourcesMd) {
    console.log(formatSourcesMarkdown(shown, { slug: flags.slug || 'photo', limit }));
    return;
  }

  console.log(`Context: ${context || '(none)'}`);
  console.log(`Queries: ${queries.join(' | ') || '(geo only)'}`);
  if (cascadeStepsUsed.length) {
    console.log(
      `Cascade steps used: ${cascadeStepsUsed.join(', ')} | enough=${enough} | ALLOW=${ranked.filter((c) => c.decision === 'ALLOW').length}`,
    );
  }
  console.log(
    `Providers: ${results.map((r) => `${r.name}=${r.candidates.length}`).join(', ') || '(none)'} | dropped by license/size: ${all.length - ranked.length} (license ${licenseRejected}) | ranked: ${ranked.length}`,
  );
  for (const warning of warnings) console.log(`! ${warning}`);
  if (skippedForKeys.length) {
    console.log(`Skipped (no API key): ${[...new Set(skippedForKeys)].join(', ')}`);
  }
  if (manualNext.length) {
    const ids = [...new Set(manualNext.map((source) => source.source_id))];
    console.log(`Manual next (no API or no key configured): ${ids.join(', ')}`);
  }
  console.log('');
  console.log(renderMarkdownTable(shown));
  console.log('');
  console.log('Next: open the landing link, verify the photo matches the place, download the');
  console.log('original, run scripts/compress-card-images.mjs for -card/-thumb sidecars, and');
  console.log('add the credit line to SOURCES.md (--sources-md prints ready lines).');
}

main().catch((error) => {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});
