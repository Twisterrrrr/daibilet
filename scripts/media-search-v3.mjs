/**
 * MEDIA.OPEN-SEARCH.V3 - batch search CLI for the Media Registry (Places PDP).
 *
 * Differences from scripts/find-open-photos.mjs (V1/V2):
 *   - independent statuses: license_decision, identity_status, quality_status,
 *     publication_status (ALLOW never equals publication permission);
 *   - structured identity: Wikidata item -> P18 image / P373 Commons category
 *     is the only MATCH source, text/geo similarity is PROBABLE at best;
 *   - cascade stops on ACCEPTED candidates (ALLOW + MATCH + PASS), not on a
 *     count of legally usable photos;
 *   - search profiles: hero / gallery / article / historical / card;
 *   - batch mode: PDP queue, JSON/JSONL/CSV input, city filter, resume,
 *     idempotent state, dry-run;
 *   - persistent local cache, per-provider limits, Retry-After, backoff,
 *     circuit breaker;
 *   - attribution records + SOURCES.md lines generated from structured data.
 *
 *   node scripts/media-search-v3.mjs --pdp pdp:f0a4a114f539113085b3 --profile hero
 *   node scripts/media-search-v3.mjs --queue review --limit 50 --profile gallery --dry-run
 *   node scripts/media-search-v3.mjs --input data/places/pdp.json --city Владивосток --resume
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  commonsGeoSearchUrl,
  commonsPrefixSearchUrl,
  commonsSearchUrl,
  licenseDecision,
  openverseSearchUrl,
  parseCommonsResponse,
  parseOpenverseResponse,
  parsePexelsResponse,
  parseUnsplashResponse,
  pexelsSearchUrl,
  unsplashSearchUrl,
} from './lib/open-photo-search.mjs';
import {
  archiveSearchUrl,
  europeanaSearchUrl,
  flickrSearchUrl,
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
} from './lib/open-photo-providers.mjs';
import {
  aicSearchUrl,
  clevelandSearchUrl,
  fetchCommonsCategory,
  fetchWikidataImage,
  parseAicResponse,
  parseClevelandResponse,
  parseWellcomeResponse,
  resolveWikidata,
  wellcomeImagesUrl,
} from './lib/media-v3-providers.mjs';
import {
  buildAttribution,
  buildPlaceQueries,
  distanceKm,
  evaluateAll,
  formatSourcesFromMetadata,
  getProfile,
  identifyCandidate,
  mergeCandidates,
  publicationStatus,
  qualityStatus,
} from './lib/media-v3-core.mjs';
import {
  createBreaker,
  createHttpCache,
  createLimiter,
  fetchJsonWithRetry,
  PROVIDER_LIMITS,
} from './lib/media-v3-net.mjs';
import {
  filterBySelection,
  filterResume,
  holdPlaceIds,
  loadPlacesFromInput,
  loadState,
  mergeStateEntry,
  normalizePlace,
  readJsonFile,
  reviewRowNumbers,
  saveState,
} from './lib/media-v3-batch.mjs';
import { computeCoverage, computeFunnel } from './lib/media-v3-qa.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const USER_AGENT = 'DaibiletMediaOpenSearch/3.0 (https://daibilet.ru; editorial image sourcing)';
const PDP_PATH = path.join(rootDir, 'data/places/pdp.json');
const REVIEW_QUEUE_PATH = path.join(rootDir, 'data/places/pdp-review-queue.json');
const DEFAULT_STATE = path.join(rootDir, 'var/media-cache/v3-state.json');
const DEFAULT_CACHE = path.join(rootDir, 'var/media-cache/http');

const HELP = `Usage: node scripts/media-search-v3.mjs [options]

Input (one of):
  --pdp <sourceKey>        Single PDP by sourceKey or sourceRow
  --input <file>           JSON array, JSONL or CSV of places/PDP
  --city <name>            All PDP of one city (from data/places/pdp.json)
  --queue <hold|review|all>  PDP selection from the Media Registry queue
  --limit <n>              Max places per run

Search:
  --profile <name>         hero | gallery | article | historical | card (default card)
  --threshold <n>          Minimum identity relevance score (default 40)
  --enough <n>             Cascade stops after n READY_FOR_QA candidates (default 3)
  --include-stock          Query stock banks (never READY_FOR_QA for a concrete place)
  --max-queries <n>        Text queries per provider (default 1)
  --providers <list>       Fixed provider list instead of the cascade

Batch / state:
  --state <file>           State file (default var/media-cache/v3-state.json)
  --cache-dir <dir>        HTTP cache directory (default var/media-cache/http)
  --resume                 Skip places already processed in the state file
  --force                  Re-process places even if they are in the state file
  --dry-run                Print the plan (queries, providers) without network
  --out <file>             Write evaluated results JSON
  --report <file>          Write a markdown report
  --contact-sheets <dir>   Write HTML contact sheets for visual review

  --help                   This message`;

function parseArgs(argv) {
  const flags = { providers: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[(i += 1)];
    switch (arg) {
      case '--help':
      case '-h':
        flags.help = true;
        break;
      case '--pdp':
        flags.pdp = next();
        break;
      case '--input':
        flags.input = next();
        break;
      case '--city':
        flags.city = next();
        break;
      case '--queue':
        flags.queue = String(next() || '').toLowerCase();
        break;
      case '--limit':
        flags.limit = Number(next());
        break;
      case '--profile':
        flags.profile = next();
        break;
      case '--threshold':
        flags.threshold = Number(next());
        break;
      case '--enough':
        flags.enough = Number(next());
        break;
      case '--include-stock':
        flags.includeStock = true;
        break;
      case '--max-queries':
        flags.maxQueries = Number(next());
        break;
      case '--providers':
        flags.providers = String(next() || '')
          .split(',')
          .map((p) => p.trim().toLowerCase())
          .filter(Boolean);
        break;
      case '--state':
        flags.state = next();
        break;
      case '--cache-dir':
        flags.cacheDir = next();
        break;
      case '--resume':
        flags.resume = true;
        break;
      case '--force':
        flags.force = true;
        break;
      case '--dry-run':
        flags.dryRun = true;
        break;
      case '--out':
        flags.out = next();
        break;
      case '--report':
        flags.report = next();
        break;
      case '--contact-sheets':
        flags.contactSheets = next();
        break;
      case '--sources-md':
        flags.sourcesMd = next();
        break;
      default:
        if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    }
  }
  return flags;
}

function loadPdp() {
  return readJsonFile(PDP_PATH).map(normalizePlace).filter(Boolean);
}

function loadReviewQueue() {
  const queue = readJsonFile(REVIEW_QUEUE_PATH);
  return queue.reviewRows || [];
}

/** Resolve the place selection from CLI flags. */
function selectPlaces(flags, state) {
  const all = loadPdp();
  let places = all;
  if (flags.pdp) {
    places = all.filter((p) => p.id === flags.pdp || String(p.sourceRow) === String(flags.pdp));
  } else if (flags.input) {
    const file = path.isAbsolute(flags.input) ? flags.input : path.join(rootDir, flags.input);
    places = loadPlacesFromInput(file).map(normalizePlace).filter(Boolean);
  } else if (flags.queue === 'review') {
    places = filterBySelection(all, { rows: reviewRowNumbers({ reviewRows: loadReviewQueue() }) });
  } else if (flags.queue === 'hold') {
    places = filterBySelection(all, { holdIds: holdPlaceIds(state) });
  }
  if (flags.city || (Number.isFinite(flags.limit) && flags.limit > 0)) {
    places = filterBySelection(places, { city: flags.city, limit: flags.limit });
  }
  return places;
}

/* ------------------------------------------------------------------ */
/* Network context: cache + limits + breaker + per-provider stats      */
/* ------------------------------------------------------------------ */

function providerForUrl(url) {
  const value = String(url);
  if (value.includes('wikidata.org')) return 'wikidata';
  if (value.includes('commons.wikimedia.org')) return 'commons';
  if (value.includes('api.openverse.org')) return 'openverse';
  if (value.includes('api.flickr.com')) return 'flickr';
  if (value.includes('pastvu.com')) return 'pastvu';
  if (value.includes('loc.gov')) return 'loc';
  if (value.includes('panoramax.xyz')) return 'panoramax';
  if (value.includes('archive.org')) return 'archive';
  if (value.includes('europeana.eu')) return 'europeana';
  if (value.includes('pixabay.com')) return 'pixabay';
  if (value.includes('artic.edu')) return 'aic';
  if (value.includes('clevelandart.org')) return 'cleveland';
  if (value.includes('wellcomecollection.org')) return 'wellcome';
  if (value.includes('api.unsplash.com')) return 'unsplash';
  if (value.includes('api.pexels.com')) return 'pexels';
  return 'other';
}

function createContext(flags) {
  const cache = createHttpCache({ dir: flags.cacheDir || DEFAULT_CACHE });
  const breaker = createBreaker({ failureThreshold: 2, cooldownMs: 10 * 60 * 1000 });
  const limiters = new Map();
  const stats = new Map();

  const statsFor = (provider) => {
    if (!stats.has(provider)) {
      stats.set(provider, {
        calls: 0,
        requests: 0,
        cacheHits: 0,
        errors: 0,
        zeroCalls: 0,
        candidatesEmitted: 0,
        placesWithResult: new Set(),
        errorsList: [],
      });
    }
    return stats.get(provider);
  };

  const limiterFor = (provider) => {
    if (!limiters.has(provider)) {
      const limits = PROVIDER_LIMITS[provider] || { maxConcurrent: 1, minIntervalMs: 500 };
      limiters.set(provider, createLimiter(limits));
    }
    return limiters.get(provider);
  };

  async function fetchJson(url, provider = providerForUrl(url)) {
    const current = statsFor(provider);
    const cached = cache.get(url);
    if (cached && cached.body) {
      current.cacheHits += 1;
      return cached.body;
    }
    current.requests += 1;
    if (breaker.isOpen(provider)) {
      current.errors += 1;
      current.errorsList.push(`provider ${provider} temporarily disabled (circuit breaker)`);
      const error = new Error(`provider ${provider} temporarily disabled (circuit breaker)`);
      error.status = 503;
      throw error;
    }
    try {
      const body = await limiterFor(provider).run(() =>
        fetchJsonWithRetry(url, {
          headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
          timeoutMs: 10000,
          retries: 1,
        }),
      );
      cache.set(url, { status: 200, body });
      breaker.success(provider);
      return body;
    } catch (error) {
      breaker.failure(provider);
      current.errors += 1;
      current.errorsList.push(String(error?.message || error).slice(0, 200));
      throw error;
    }
  }

  return { fetchJson, cache, breaker, stats, statsFor, distance: distanceKm };
}

function hasApiKey(provider) {
  const keyEnv = PROVIDER_ENV_KEYS[provider];
  if (!keyEnv) return true;
  return Boolean(process.env[keyEnv]);
}

function firstQuery(queries, script) {
  return queries.find((q) => q.script === script)?.text || '';
}

/* ------------------------------------------------------------------ */
/* Providers (V3)                                                      */
/* ------------------------------------------------------------------ */

const hasCoords = (place) => Number.isFinite(place.lat) && Number.isFinite(place.lon);

const V3_PROVIDERS = {
  wikidata: {
    async run(ctx, place, queries, opts) {
      const wikidata = await resolveWikidata(ctx, place);
      if (!wikidata) return { candidates: [], wikidata: null };
      const candidates = [];
      if (wikidata.imageFile) candidates.push(...(await fetchWikidataImage(ctx, wikidata)));
      if (wikidata.commonsCategory) {
        candidates.push(...(await fetchCommonsCategory(ctx, wikidata, opts.categoryLimit || 15)));
      }
      return { candidates, wikidata };
    },
  },
  commons: {
    async run(ctx, place, queries, opts) {
      const out = [];
      const text = firstQuery(queries, 'cyrillic') || firstQuery(queries, 'latin');
      if (text) {
        try {
          const json = await ctx.fetchJson(commonsSearchUrl({ query: text, limit: opts.perProviderLimit }));
          out.push(...parseCommonsResponse(json));
        } catch (error) {
          const message = String(error?.message || error);
          if (!message.includes('too-busy')) throw error;
          const json = await ctx.fetchJson(
            commonsPrefixSearchUrl({ query: text, limit: opts.perProviderLimit }),
          );
          out.push(...parseCommonsResponse(json));
        }
      }
      if (hasCoords(place)) {
        const json = await ctx.fetchJson(
          commonsGeoSearchUrl({ lat: place.lat, lon: place.lon, radius: 1500, limit: 20 }),
        );
        out.push(...parseCommonsResponse(json, { geo: true }));
      }
      return { candidates: out };
    },
  },
  pastvu: {
    async run(ctx, place) {
      if (!hasCoords(place)) return { candidates: [] };
      const json = await ctx.fetchJson(pastvuSearchUrl({ lat: place.lat, lon: place.lon, limit: 12 }));
      return { candidates: parsePastVuResponse(json) };
    },
  },
  openverse: {
    async run(ctx, place, queries, opts) {
      const query = firstQuery(queries, 'cyrillic') || firstQuery(queries, 'latin');
      if (!query) return { candidates: [] };
      // Anonymous Openverse limit is 10 searches/day; stay well below it per run.
      if (ctx.statsFor('openverse').requests >= (opts.openverseMaxRequests ?? 4)) {
        return { candidates: [] };
      }
      const json = await ctx.fetchJson(openverseSearchUrl({ query, limit: opts.perProviderLimit }), 'openverse');
      return { candidates: parseOpenverseResponse(json) };
    },
  },
  loc: {
    async run(ctx, place, queries, opts) {
      const query = firstQuery(queries, 'latin');
      if (!query) return { candidates: [] };
      const json = await ctx.fetchJson(locSearchUrl({ query, limit: opts.perProviderLimit }));
      return { candidates: parseLocResponse(json) };
    },
  },
  archive: {
    async run(ctx, place, queries, opts) {
      const query = firstQuery(queries, 'latin');
      if (!query) return { candidates: [] };
      const json = await ctx.fetchJson(archiveSearchUrl({ query, limit: opts.perProviderLimit }));
      return { candidates: parseArchiveResponse(json) };
    },
  },
  panoramax: {
    async run(ctx, place) {
      if (!hasCoords(place)) return { candidates: [] };
      const json = await ctx.fetchJson(
        panoramaxSearchUrl({ lat: place.lat, lon: place.lon, radius: 300, limit: 10 }),
      );
      return { candidates: parsePanoramaxResponse(json) };
    },
  },
  aic: {
    async run(ctx, place, queries, opts) {
      const query = firstQuery(queries, 'latin');
      if (!query) return { candidates: [] };
      const json = await ctx.fetchJson(aicSearchUrl({ query, limit: opts.museumLimit || 5 }));
      return { candidates: parseAicResponse(json) };
    },
  },
  cleveland: {
    async run(ctx, place, queries, opts) {
      const query = firstQuery(queries, 'latin');
      if (!query) return { candidates: [] };
      const json = await ctx.fetchJson(clevelandSearchUrl({ query, limit: opts.museumLimit || 5 }));
      return { candidates: parseClevelandResponse(json) };
    },
  },
  wellcome: {
    async run(ctx, place, queries, opts) {
      const query = firstQuery(queries, 'latin');
      if (!query) return { candidates: [] };
      const json = await ctx.fetchJson(wellcomeImagesUrl({ query, limit: opts.museumLimit || 5 }));
      return { candidates: parseWellcomeResponse(json) };
    },
  },
  flickr: {
    async run(ctx, place, queries, opts) {
      const query = firstQuery(queries, 'latin');
      const json = await ctx.fetchJson(
        flickrSearchUrl({
          query,
          lat: place.lat,
          lon: place.lon,
          radiusKm: 2,
          limit: opts.perProviderLimit,
          apiKey: process.env[PROVIDER_ENV_KEYS.flickr],
        }),
      );
      return { candidates: parseFlickrResponse(json) };
    },
  },
  europeana: {
    async run(ctx, place, queries, opts) {
      const query = firstQuery(queries, 'latin');
      if (!query) return { candidates: [] };
      const json = await ctx.fetchJson(
        europeanaSearchUrl({
          query,
          limit: opts.perProviderLimit,
          apiKey: process.env[PROVIDER_ENV_KEYS.europeana],
        }),
      );
      return { candidates: parseEuropeanaResponse(json) };
    },
  },
  unsplash: {
    async run(ctx, place, queries, opts) {
      const query = firstQuery(queries, 'latin');
      if (!query) return { candidates: [] };
      const json = await ctx.fetchJson(unsplashSearchUrl({ query, limit: opts.perProviderLimit }));
      return { candidates: parseUnsplashResponse(json) };
    },
  },
  pexels: {
    async run(ctx, place, queries, opts) {
      const query = firstQuery(queries, 'latin');
      if (!query) return { candidates: [] };
      const json = await ctx.fetchJson(pexelsSearchUrl({ query, limit: opts.perProviderLimit }));
      return { candidates: parsePexelsResponse(json) };
    },
  },
  pixabay: {
    async run(ctx, place, queries, opts) {
      const query = firstQuery(queries, 'latin');
      if (!query) return { candidates: [] };
      const json = await ctx.fetchJson(
        pixabaySearchUrl({ query, limit: opts.perProviderLimit, apiKey: process.env[PROVIDER_ENV_KEYS.pixabay] }),
      );
      return { candidates: parsePixabayResponse(json) };
    },
  },
};

/** Cascade steps in V3 order. The stock step is off unless --include-stock. */
const CASCADE = [
  { step: 1, id: 'wikidata_identity', providers: ['wikidata'] },
  { step: 2, id: 'commons_structured', providers: ['commons', 'openverse'] },
  { step: 3, id: 'historical_archives', providers: ['pastvu', 'loc', 'archive', 'panoramax'] },
  { step: 4, id: 'museums', providers: ['aic', 'cleveland', 'wellcome'], placeTypes: ['MUSEUM'] },
  { step: 5, id: 'keyed_geographic', providers: ['flickr', 'europeana'] },
  { step: 6, id: 'stock', providers: ['unsplash', 'pexels', 'pixabay'], stock: true },
];

/* ------------------------------------------------------------------ */
/* Evaluation                                                          */
/* ------------------------------------------------------------------ */

// evaluateCandidate / evaluateAll now live in media-v3-core.mjs so the QA
// recalculation script uses exactly the same gates as the CLI.


/* ------------------------------------------------------------------ */
/* Place processing (cascade)                                          */
/* ------------------------------------------------------------------ */

function copyOperatorDecisions(previousCandidates, mergedCandidates) {
  const decisions = new Map(
    (previousCandidates || [])
      .filter((c) => c.operator_decision)
      .map((c) => [c.original_id || c.id, c.operator_decision]),
  );
  for (const candidate of mergedCandidates) {
    const key = candidate.original_id || candidate.id;
    if (decisions.has(key)) candidate.operator_decision = decisions.get(key);
  }
  return mergedCandidates;
}

async function processPlace(place, ctx, flags, state) {
  const startedAt = Date.now();
  const profileName = flags.profile || 'card';
  const threshold = Number.isFinite(flags.threshold) ? flags.threshold : 40;
  const enough = Number.isFinite(flags.enough) && flags.enough > 0 ? flags.enough : 3;
  const perProviderLimit = 20;
  const opts = { perProviderLimit, categoryLimit: 15, museumLimit: 5 };
  const queries = buildPlaceQueries(place);
  const providerFilter = flags.providers && flags.providers.length ? new Set(flags.providers) : null;
  const previous = state.places?.[place.id] || null;

  let candidates = [];
  let wikidata = null;
  const stepsUsed = [];
  const skipped = [];
  let rawTotal = 0;

  const acceptedCount = () =>
    evaluateAll(candidates, place, profileName, threshold).kept.filter(
      (c) => c.publication_status === 'READY_FOR_QA' || c.publication_status === 'ACCEPTED',
    ).length;

  for (const step of CASCADE) {
    if (step.placeTypes && !step.placeTypes.includes(place.placeType)) {
      skipped.push(`${step.id}: skipped for placeType ${place.placeType || 'unknown'}`);
      continue;
    }
    for (const name of step.providers) {
      if (providerFilter && !providerFilter.has(name)) continue;
      if (step.stock && !flags.includeStock) {
        skipped.push(`${name}: stock excluded for place identity`);
        continue;
      }
      if (!hasApiKey(name)) {
        skipped.push(`${name}: no ${PROVIDER_ENV_KEYS[name]}`);
        continue;
      }
      const provider = V3_PROVIDERS[name];
      if (!provider) continue;
      const stats = ctx.statsFor(name);
      stats.calls += 1;
      try {
        const result = await provider.run(ctx, place, queries, opts);
        if (result.wikidata) wikidata = result.wikidata;
        const incoming = result.candidates || [];
        rawTotal += incoming.length;
        stats.candidatesEmitted += incoming.length;
        if (incoming.length === 0) stats.zeroCalls += 1;
        else stats.placesWithResult.add(place.id);
        candidates = mergeCandidates(candidates, incoming);
      } catch (error) {
        const message = String(error?.message || error);
        if (!message.startsWith('provider ')) {
          stats.errors += 1;
          stats.errorsList.push(message.slice(0, 200));
        }
      }
    }
    stepsUsed.push(step.id);
    if (acceptedCount() >= enough) break;
  }

  const { evaluated, kept } = evaluateAll(candidates, place, profileName, threshold);
  const merged = copyOperatorDecisions(
    previous?.candidates || [],
    mergeCandidates(previous?.candidates || [], kept),
  );

  const entry = {
    processed_at: new Date().toISOString(),
    profile: profileName,
    threshold,
    enough,
    queries: queries.map((q) => q.text),
    wikidata: wikidata
      ? {
          qid: wikidata.qid,
          label_ru: wikidata.labelRu,
          label_en: wikidata.labelEn,
          image_file: wikidata.imageFile,
          commons_category: wikidata.commonsCategory,
        }
      : null,
    steps_used: stepsUsed,
    skipped,
    candidates: merged,
  };
  state.places[place.id] = entry;

  return {
    place,
    queries,
    wikidata,
    profile: profileName,
    stepsUsed,
    skipped,
    rawTotal,
    evaluated,
    kept,
    stored: merged,
    elapsedMs: Date.now() - startedAt,
  };
}

/* ------------------------------------------------------------------ */
/* Reporting                                                           */
/* ------------------------------------------------------------------ */

function countBy(list, key) {
  const out = {};
  for (const item of list) {
    const value = item[key] || 'none';
    out[value] = (out[value] || 0) + 1;
  }
  return out;
}

export function buildSummary(results, ctx, startedAt) {
  const byProvider = {};
  for (const [name, stats] of ctx.stats.entries()) {
    const own = results.flatMap((r) => r.evaluated.filter((c) => c.source === name));
    const keptOwn = results.flatMap((r) => (r.kept || []).filter((c) => c.source === name));
    byProvider[name] = {
      calls: stats.calls,
      http_requests: stats.requests,
      cache_hits: stats.cacheHits,
      candidates_emitted: stats.candidatesEmitted,
      places_with_result: stats.placesWithResult.size,
      zero_calls: stats.zeroCalls,
      errors: stats.errors,
      errors_sample: stats.errorsList.slice(0, 3),
      candidates_by_source: own.length,
      kept_by_source: keptOwn.length,
      license: countBy(own, 'license_decision'),
      identity: countBy(own, 'identity_status'),
      publication: countBy(keptOwn, 'publication_status'),
    };
  }
  const allEvaluated = results.flatMap((r) => r.evaluated);
  const allKept = results.flatMap((r) => r.kept || []);
  return {
    generated_at: new Date().toISOString(),
    elapsed_ms: Date.now() - startedAt,
    places: results.length,
    queries_total: results.reduce((n, r) => n + r.queries.length, 0),
    funnel: computeFunnel(results),
    license: countBy(allEvaluated, 'license_decision'),
    identity: countBy(allEvaluated, 'identity_status'),
    publication: countBy(allKept, 'publication_status'),
    coverage: computeCoverage(results),
    wikidata_resolved: results.filter((r) => r.wikidata).length,
    by_provider: byProvider,
    cache: ctx.cache.flushStats(),
    breaker: ctx.breaker.snapshot(),
  };
}

export function renderReportMarkdown(summary, results, flags = {}) {
  const lines = [];
  const funnel = summary.funnel || {};
  const coverage = summary.coverage || {};
  lines.push(`# MEDIA.OPEN-SEARCH.V3: batch report`);
  lines.push('');
  lines.push(`Generated: ${summary.generated_at}`);
  lines.push(
    `Profile: ${flags.profile || 'card'} | threshold: ${flags.threshold ?? 40} | enough: ${flags.enough ?? 3}`,
  );
  lines.push('');
  lines.push('## Totals');
  lines.push('');
  lines.push(`- places: ${summary.places}`);
  lines.push(`- queries generated: ${summary.queries_total}`);
  lines.push(`- wikidata items resolved: ${summary.wikidata_resolved}`);
  lines.push(`- elapsed: ${(summary.elapsed_ms / 1000).toFixed(1)} s`);
  lines.push(`- license (by unique evaluated): ${JSON.stringify(summary.license)}`);
  lines.push(`- identity (by unique evaluated): ${JSON.stringify(summary.identity)}`);
  lines.push(`- publication (by kept candidates): ${JSON.stringify(summary.publication)}`);
  lines.push(`- cache: ${JSON.stringify(summary.cache)}`);
  lines.push('');
  lines.push('## Pipeline funnel (one denominator per stage)');
  lines.push('');
  lines.push('| stage | count |');
  lines.push('|---|---|');
  lines.push(`| provider emissions (all PDP, before dedupe) | ${funnel.provider_emissions ?? 0} |`);
  lines.push(
    `| unique after dedupe (= evaluated; license/identity denominator) | ${funnel.unique_after_dedupe ?? 0} |`,
  );
  lines.push(`| dedupe removed (emissions - unique) | ${funnel.dedupe_removed ?? 0} |`);
  lines.push(
    `| kept after identity/threshold (publication denominator) | ${funnel.kept_after_identity_threshold ?? 0} |`,
  );
  lines.push(
    `| filtered out by identity/threshold | ${funnel.filtered_out_by_identity_or_threshold ?? 0} |`,
  );
  lines.push('');
  lines.push('## PDP coverage');
  lines.push('');
  lines.push(`- PDP with at least one READY_FOR_QA: ${coverage.places_ready_for_qa ?? 0}`);
  lines.push(`- PDP with REVIEW only: ${coverage.places_review_only ?? 0}`);
  lines.push(`- PDP without usable candidates: ${coverage.places_without_usable_candidates ?? 0}`);
  lines.push(
    `- READY_FOR_QA candidates: ${coverage.ready_for_qa_candidates ?? 0}, REVIEW candidates: ${coverage.review_candidates ?? 0}`,
  );
  lines.push(
    `- modern: ${coverage.modern?.places ?? 0} PDP / ${coverage.modern?.candidates ?? 0} candidates; historical: ${coverage.historical?.places ?? 0} PDP / ${coverage.historical?.candidates ?? 0} candidates`,
  );
  lines.push(`- unique PDP per provider: ${JSON.stringify(coverage.provider_unique_places || {})}`);
  lines.push('');
  lines.push('## Per provider');
  lines.push('');
  lines.push(
    'calls = provider invocations; http = network requests (cache misses); emitted = candidates returned by the provider step; by source = candidates with this source in the evaluated set.',
  );
  lines.push('');
  lines.push(
    '| provider | calls | http | cache hits | emitted | places with result | zero calls | errors | candidates by source | kept by source | READY_FOR_QA | REVIEW |',
  );
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const [name, stats] of Object.entries(summary.by_provider)) {
    lines.push(
      `| ${name} | ${stats.calls} | ${stats.http_requests} | ${stats.cache_hits} | ${stats.candidates_emitted} | ${stats.places_with_result} | ${stats.zero_calls} | ${stats.errors} | ${stats.candidates_by_source} | ${stats.kept_by_source} | ${stats.publication.READY_FOR_QA || 0} | ${stats.publication.REVIEW || 0} |`,
    );
    if (stats.errors_sample?.length) {
      lines.push(
        `|  |  |  |  |  |  |  |  |  |  |  | ${stats.errors_sample.join('; ').replace(/\|/g, '/')} |`,
      );
    }
  }
  lines.push('');
  lines.push('## Per place');
  lines.push('');
  lines.push('| place | city | wikidata | kept | READY_FOR_QA | REVIEW | HOLD | REJECTED | steps | ms |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const result of results) {
    const pub = countBy(result.kept || [], 'publication_status');
    lines.push(
      `| ${result.place.name} | ${result.place.city} | ${result.wikidata?.qid || '-'} | ${(result.kept || []).length} | ${pub.READY_FOR_QA || 0} | ${pub.REVIEW || 0} | ${pub.HOLD || 0} | ${pub.REJECTED || 0} | ${result.stepsUsed.join(',')} | ${result.elapsedMs} |`,
    );
  }
  lines.push('');
  lines.push('## Notes');
  lines.push('');
  lines.push(
    '- READY_FOR_QA = ALLOW + identity MATCH (Wikidata P18 with a verified QID<->Place binding) + quality PASS. It is an automatic recommendation for visual acceptance, not publication approval.',
  );
  lines.push('- ACCEPTED is assigned only from an external QA decision; nothing here publishes a photo.');
  lines.push('- Commons category is a strong signal (PROBABLE), not MATCH.');
  return lines.join('\n');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** HTML contact sheets for visual acceptance (internal artifact, no publishing). */
export function writeContactSheets(dir, results, summary) {
  fs.mkdirSync(dir, { recursive: true });
  const parts = [];
  parts.push('<!doctype html><html lang="ru"><head><meta charset="utf-8">');
  parts.push('<title>MEDIA.OPEN-SEARCH.V3 contact sheets</title>');
  parts.push(
    '<style>body{font-family:system-ui,sans-serif;margin:24px;background:#f8fafc;color:#0f172a}' +
      'h1{font-size:22px}h2{font-size:18px;margin:28px 0 8px}h2 small{color:#64748b;font-weight:400}' +
      '.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}' +
      '.card{margin:0;background:#fff;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden}' +
      '.card img{display:block;width:100%;height:160px;object-fit:cover;background:#e2e8f0}' +
      '.card figcaption{padding:8px;font-size:12px;line-height:1.35}' +
      '.badge{display:inline-block;padding:2px 6px;border-radius:4px;font-weight:600;margin-bottom:4px}' +
      '.ready_for_qa .badge{background:#dbeafe;color:#1e40af}.accepted .badge{background:#dcfce7;color:#166534}.review .badge{background:#fef9c3;color:#854d0e}' +
      '.hold .badge{background:#e0e7ff;color:#3730a3}.rejected .badge{background:#fee2e2;color:#991b1b}' +
      '.title{font-weight:600}.meta{color:#64748b}</style></head><body>',
  );
  parts.push('<h1>MEDIA.OPEN-SEARCH.V3: contact sheets (visual acceptance only)</h1>');
  parts.push(
    `<p>${escapeHtml(summary.generated_at)} | places: ${summary.places} | candidates: ${summary.stored_candidates} | ALLOW is not publication permission</p>`,
  );
  for (const result of results) {
    const shown = (result.stored || [])
      .filter((c) => ['READY_FOR_QA', 'ACCEPTED', 'REVIEW'].includes(c.publication_status))
      .slice(0, 12);
    if (!shown.length) continue;
    parts.push(
      `<section><h2>${escapeHtml(result.place.name)} <small>${escapeHtml(result.place.city)}${
        result.wikidata?.qid ? ` | ${escapeHtml(result.wikidata.qid)}` : ''
      }</small></h2><div class="grid">`,
    );
    for (const c of shown) {
      parts.push(
        `<figure class="card ${c.publication_status.toLowerCase()}">` +
          `<img loading="lazy" src="${escapeHtml(c.directUrl)}" alt="">` +
          `<figcaption><div class="badge">${escapeHtml(
            `${c.publication_status} / ${c.license_decision} / ${c.identity_status} / ${c.quality_status}`,
          )}</div>` +
          `<div class="title">${escapeHtml(c.title || '')}</div>` +
          `<div class="meta">${escapeHtml(c.provider || c.source)} | ${escapeHtml(c.license?.label || '')}${
            c.width ? ` | ${c.width}x${c.height}` : ' | ?x?'
          }</div>` +
          `<div class="meta">${escapeHtml(c.author || 'author unknown')} | <a href="${escapeHtml(c.landingUrl)}" target="_blank" rel="noopener">source page</a></div>` +
          `</figcaption></figure>`,
      );
    }
    parts.push('</div></section>');
  }
  parts.push('</body></html>');
  const file = path.join(dir, 'contact-sheets.html');
  fs.writeFileSync(file, parts.join('\n'), 'utf8');
  return file;
}

async function loadEnvFile() {
  try {
    const { config } = await import('dotenv');
    config({ path: path.join(rootDir, '.env'), quiet: true });
  } catch {
    // dotenv is optional: key-less providers work without it
  }
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(HELP);
    return;
  }
  await loadEnvFile();
  const startedAt = Date.now();
  const profileName = flags.profile || 'card';
  getProfile(profileName);

  const statePath = flags.state || DEFAULT_STATE;
  const state = loadState(statePath);
  let places = selectPlaces(flags, state);
  if (flags.resume) places = filterResume(places, state);
  if (!places.length) {
    console.error('No places selected (check --pdp/--input/--city/--queue/--limit/--resume)');
    process.exitCode = 1;
    return;
  }

  if (flags.dryRun) {
    for (const place of places) {
      const queries = buildPlaceQueries(place);
      console.log(`${place.id} | ${place.name} | ${place.city}`);
      for (const query of queries) console.log(`  ${query.kind.padEnd(16)} [${query.script}] ${query.text}`);
    }
    console.log('');
    console.log(
      `Dry run: ${places.length} places, profile=${profileName}. Cascade: ${CASCADE.flatMap((s) => s.providers).join(', ')}`,
    );
    return;
  }

  const ctx = createContext(flags);
  const results = [];
  for (const place of places) {
    const result = await processPlace(place, ctx, flags, state);
    results.push(result);
    saveState(statePath, state);
    const pub = {};
    for (const candidate of result.stored) {
      pub[candidate.publication_status] = (pub[candidate.publication_status] || 0) + 1;
    }
    console.log(
      `[${results.length}/${places.length}] ${place.name} (${place.city}): kept=${result.stored.length} ${JSON.stringify(pub)} steps=${result.stepsUsed.join(',')} ${result.elapsedMs}ms`,
    );
  }

  const summary = buildSummary(results, ctx, startedAt);

  if (flags.out) {
    const target = path.isAbsolute(flags.out) ? flags.out : path.join(rootDir, flags.out);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(
      target,
      `${JSON.stringify(
        {
          summary,
          results: results.map((r) => ({
            place: r.place,
            profile: r.profile,
            queries: r.queries,
            wikidata: r.wikidata,
            stepsUsed: r.stepsUsed,
            skipped: r.skipped,
            rawTotal: r.rawTotal,
            kept: r.kept,
            stored: r.stored,
            evaluated: r.evaluated,
          })),
        },
        null,
        1,
      )}\n`,
      'utf8',
    );
  }
  if (flags.report) {
    const target = path.isAbsolute(flags.report) ? flags.report : path.join(rootDir, flags.report);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${renderReportMarkdown(summary, results, flags)}\n`, 'utf8');
    fs.writeFileSync(
      target.replace(/\.md$/i, '.summary.json'),
      `${JSON.stringify(summary, null, 1)}\n`,
      'utf8',
    );
  }
  if (flags.contactSheets) {
    const dir = path.isAbsolute(flags.contactSheets)
      ? flags.contactSheets
      : path.join(rootDir, flags.contactSheets);
    const file = writeContactSheets(dir, results, summary);
    console.log(`contact sheets: ${file}`);
  }
  if (flags.sourcesMd) {
    const target = path.isAbsolute(flags.sourcesMd) ? flags.sourcesMd : path.join(rootDir, flags.sourcesMd);
    const blocks = [];
    for (const result of results) {
      const records = result.stored
        .filter((c) => ['READY_FOR_QA', 'ACCEPTED', 'REVIEW'].includes(c.publication_status) && c.attribution)
        .map((c) => c.attribution);
      if (!records.length) continue;
      const slug = String(result.place.id).replace(/^pdp:/, '').slice(0, 24);
      blocks.push(
        `## ${result.place.name} (${result.place.city})\n\n${formatSourcesFromMetadata(records, { slug, limit: 5 })}`,
      );
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(
      target,
      `# SOURCES.md candidates generated by media-search-v3 (${summary.generated_at})\n\n${blocks.join('\n\n')}\n`,
      'utf8',
    );
  }

  console.log('');
  console.log(renderReportMarkdown(summary, results, flags).split('\n').slice(0, 34).join('\n'));
}

main().catch((error) => {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});









