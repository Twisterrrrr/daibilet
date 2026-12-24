/**
 * Find open-license photos for a context (city hub, place card, blog article).
 *
 *   node scripts/find-open-photos.mjs "Ульяновск набережная Волги"
 *   node scripts/find-open-photos.mjs "Уфа, Гостиный двор" --lat 54.7351 --lon 55.9587
 *   node scripts/find-open-photos.mjs --context-file docs/drafts/article.md --limit 15
 *   node scripts/find-open-photos.mjs "Казань Кремль" --sources-md --slug kazan-kreml
 *
 * Providers (comma separated via --provider, default: commons,openverse):
 *   commons   - Wikimedia Commons API, no key. Text search + geosearch by lat/lon.
 *   openverse - Openverse API, no key. Anonymous limit is 10 searches/day
 *               (set OPENVERSE_TOKEN to raise it).
 *   unsplash  - Unsplash API, needs UNSPLASH_ACCESS_KEY.
 *   pexels    - Pexels API, needs PEXELS_API_KEY.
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
  isOpenCommercialLicense,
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const USER_AGENT = 'DaibiletOpenPhotoFinder/1.0 (https://daibilet.ru; editorial image sourcing)';
const DEFAULT_PROVIDERS = ['commons', 'openverse'];

const HELP = `Usage: node scripts/find-open-photos.mjs [context...] [options]

Context:
  [context...]           Free-form text (place name, article title, description)
  --query <text>         Extra search query, repeatable, passed to providers first
  --context-file <path>  Read extra context from a text/markdown/json file

Place:
  --lat <deg> --lon <deg>  Coordinates for Wikimedia Commons geosearch
  --radius <meters>        Geosearch radius (default 10000)

Options:
  --provider <list>      commons,openverse,unsplash,pexels (default: commons,openverse)
  --limit <n>            Max candidates to print (default 12)
  --min-width <px>       Drop photos narrower than this (default 800)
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

const PROVIDERS = {
  commons: searchCommons,
  openverse: searchOpenverse,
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

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(HELP);
    return;
  }
  await loadEnvFile();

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
  const requested = flags.providers && flags.providers.length ? flags.providers : DEFAULT_PROVIDERS;
  const providers = requested.filter((name) => {
    if (PROVIDERS[name]) return true;
    console.error(`Unknown provider ignored: ${name}`);
    return false;
  });
  const limit = flags.limit || 12;
  const minWidth = flags.minWidth || 800;
  const tokens = tokenize(context);

  const results = await Promise.all(
    providers.map(async (name) => {
      try {
        const { candidates, warnings } = await PROVIDERS[name]({
          queries,
          coords,
          limit: Math.max(limit * 2, 20),
        });
        return { name, candidates, warnings };
      } catch (error) {
        return { name, candidates: [], warnings: [`${name} failed: ${error?.message || error}`] };
      }
    }),
  );

  const all = results.flatMap((result) => result.candidates);
  const warnings = results.flatMap((result) => result.warnings);
  const licenseRejected = all.filter(
    (c) => !isOpenCommercialLicense(c.license?.code || c.license?.label),
  ).length;

  let ranked = rankCandidates(all, tokens, { minWidth, landscape: true });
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
  console.log(
    `Providers: ${results.map((r) => `${r.name}=${r.candidates.length}`).join(', ')} | dropped by license/size: ${all.length - ranked.length} (license ${licenseRejected}) | ranked: ${ranked.length}`,
  );
  for (const warning of warnings) console.log(`! ${warning}`);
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
