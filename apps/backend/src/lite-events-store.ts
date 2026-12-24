/**
 * DAIBILET Lite (Events read path): in-process generation store.
 *
 * Keeps one active generation and lazily loads only the requested city document
 * (point read). Every document is verified against the manifest sha256 before
 * it is parsed, and a cache entry never outlives its generation: on a switch
 * the previous generation's documents are dropped, so two generations are not
 * kept alive at the same time. Pointer re-checks are single-flight and gated by
 * a stat of `pointer.json`.
 *
 * Memory contract (explicit, measurable through `metrics`):
 *
 *   retained source bytes = cachedCityBytes + pinnedFacetBytes
 *
 * - `cachedCityBytes` <= `cityCacheBudgetBytes` (default 16 MiB, env
 *   `DAIBILET_LITE_EVENTS_CACHE_BYTES`) and at most `maxCachedCities` documents.
 *   Eviction is least-recently-used.
 * - A single city document larger than the whole budget is a real case, so the
 *   rule is explicit: it is still cached - alone, evicting everything else - and
 *   counted in `oversizedCityDocuments`. The budget is therefore a per-working-set
 *   bound, not a hard per-document cap; `MAX_CITY_DOCUMENT_BYTES` (32 MiB) is the
 *   hard one and a document above it is refused as corrupt.
 * - The national facet index is pinned for the active generation: every request
 *   counts the `cities` facet against it, so it is never evicted and its size is
 *   reported separately in `pinnedFacetBytes` instead of being charged to the
 *   city budget.
 * - Both figures are source JSON bytes; V8 keeps roughly 1.5x of that as live
 *   objects (measured: 10.06 MB of documents -> +15.7 MB heap after a full GC).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  LITE_EVENTS_POINTER_FILE,
  isLiteGenerationServable,
  liteEventsGenerationPath,
  resolveLiteEventsGeneration,
  LiteEventsGenerationError,
} from './lite-events-generation.js';
import {
  LITE_EVENTS_CITY_SCHEMA,
  LITE_EVENTS_FACETS_SCHEMA,
  inspectLiteEventsDict,
  liteEventsSha256,
  liteGenerationIdentity,
  type LiteCityDocument,
  type LiteEventsManifest,
  type LiteFacetsDocument,
  type LiteGenerationRef,
} from './lite-events-types.js';

const MAX_CITY_DOCUMENT_BYTES = 32 * 1024 * 1024;
const MAX_FACETS_DOCUMENT_BYTES = 64 * 1024 * 1024;
/** Hard cap on cached city documents; the byte budget below is the real bound. */
const DEFAULT_MAX_CACHED_CITIES = 32;
/**
 * Byte budget of the parsed city documents kept for the active generation,
 * counted in the UTF-8 JSON bytes each document was parsed from (V8 retains
 * roughly 1.5x that as live objects). A city document is cached whole or not at
 * all, so the budget also works as a "how many large cities fit" knob: the
 * current catalog has three ~4.2 MB city documents (Москва, Санкт-Петербург and
 * the lowercased cyrillic key), ~9.2 MB for the multi-city working set, and the
 * previous count cap of 8 documents allowed up to ~34 MB of them. Eviction
 * thrashes badly - a 5 MB budget measured PSS 213-311 MB instead of 180-185 -
 * so the default leaves room for the big documents. The national facet index is
 * pinned and not part of this budget - every request counts the `cities` facet
 * against it.
 */
const DEFAULT_MAX_CACHED_CITY_BYTES = 16 * 1024 * 1024;

export interface LiteEventsStoreMetrics {
  pointerChecks: number;
  pointerReloads: number;
  generationSwitches: number;
  cityDocumentLoads: number;
  cityDocumentCacheHits: number;
  facetDocumentLoads: number;
  facetDocumentCacheHits: number;
  documentParses: number;
  bytesRead: number;
  lastAdoptMs: number;
  /** Cached city documents evicted by the count/byte budget. */
  cityDocumentEvictions: number;
  /** Source bytes of the city documents currently cached. */
  cachedCityBytes: number;
  /** Budget the city cache is held to (bytes). */
  cityCacheBudgetBytes: number;
  /** Source bytes of the pinned national facet index (not part of the budget). */
  pinnedFacetBytes: number;
  /** Loads of a city document larger than the whole budget (cached alone). */
  oversizedCityDocuments: number;
}

export interface LiteEventsStoreOptions {
  dir: string;
  now?: () => number;
  /** Parsed city documents kept in memory for the active generation. */
  maxCachedCities?: number;
  /** Byte budget of the cached city documents (source JSON bytes). */
  maxCachedCityBytes?: number;
  /** Maximum age of the snapshot behind a generation (see `resolveLiteEventsGeneration`). */
  maxSourceAgeMs?: number;
}

export type LiteActiveGeneration =
  | { status: 'ok'; source: 'current' | 'previous'; ref: LiteGenerationRef; manifest: LiteEventsManifest }
  | { status: 'missing' | 'corrupt' | 'expired' | 'stale' };

function assertCityDocument(value: unknown, file: string): LiteCityDocument {
  const doc = value as Partial<LiteCityDocument> | null;
  if (!doc || typeof doc !== 'object' || doc.schema !== LITE_EVENTS_CITY_SCHEMA || !Array.isArray(doc.rows)) {
    throw new LiteEventsGenerationError('document_corrupt', `city document ${file} has an unexpected shape`);
  }
  return doc as LiteCityDocument;
}

function assertFacetsDocument(value: unknown, file: string): LiteFacetsDocument {
  const doc = value as Partial<LiteFacetsDocument> | null;
  if (!doc || typeof doc !== 'object' || doc.schema !== LITE_EVENTS_FACETS_SCHEMA || !Array.isArray(doc.rows)) {
    throw new LiteEventsGenerationError('document_corrupt', `facets document ${file} has an unexpected shape`);
  }
  // The index dictionary is part of the generation; synthetic documents (tests,
  // fixtures) may omit it, and the reader then refuses the generation (R2 fallback).
  if (doc.dict !== undefined) {
    const inspection = inspectLiteEventsDict(doc.dict);
    if (!inspection.ok) {
      throw new LiteEventsGenerationError(
        'document_corrupt',
        `facets document ${file}: ${inspection.reason}`,
      );
    }
  }
  return doc as LiteFacetsDocument;
}

export class LiteEventsGenerationStore {
  readonly #dir: string;
  readonly #now: () => number;
  readonly #maxCachedCities: number;
  readonly #maxCachedCityBytes: number;
  readonly #maxSourceAgeMs: number | undefined;
  readonly #metrics: LiteEventsStoreMetrics = {
    pointerChecks: 0,
    pointerReloads: 0,
    generationSwitches: 0,
    cityDocumentLoads: 0,
    cityDocumentCacheHits: 0,
    facetDocumentLoads: 0,
    facetDocumentCacheHits: 0,
    documentParses: 0,
    bytesRead: 0,
    lastAdoptMs: 0,
    cityDocumentEvictions: 0,
    cachedCityBytes: 0,
    cityCacheBudgetBytes: 0,
    pinnedFacetBytes: 0,
    oversizedCityDocuments: 0,
  };
  #pointerStamp: string | null = null;
  #active: LiteActiveGeneration | null = null;
  #resolvePromise: Promise<LiteActiveGeneration> | null = null;
  /** Full identity (`sequence|manifestSha256`) of the generation the caches belong to. */
  #activeIdentity = '';
  #cityDocs = new Map<string, { document: LiteCityDocument; bytes: number }>();
  #cityPromises = new Map<string, Promise<LiteCityDocument | null>>();
  #facetsDoc: LiteFacetsDocument | null = null;
  #facetsIdentity = '';
  #facetsPromise: Promise<LiteFacetsDocument> | null = null;
  #facetsPromiseIdentity = '';

  constructor(options: LiteEventsStoreOptions) {
    this.#dir = options.dir;
    this.#now = options.now ?? (() => Date.now());
    this.#maxCachedCities = Math.max(1, options.maxCachedCities ?? DEFAULT_MAX_CACHED_CITIES);
    this.#maxCachedCityBytes = Math.max(1, options.maxCachedCityBytes ?? DEFAULT_MAX_CACHED_CITY_BYTES);
    this.#maxSourceAgeMs = options.maxSourceAgeMs;
    this.#metrics.cityCacheBudgetBytes = this.#maxCachedCityBytes;
  }

  get metrics(): LiteEventsStoreMetrics {
    return { ...this.#metrics };
  }

  async resolveActive(): Promise<LiteActiveGeneration> {
    if (this.#resolvePromise) return this.#resolvePromise;
    this.#resolvePromise = this.#resolveActiveOnce().finally(() => {
      this.#resolvePromise = null;
    });
    return this.#resolvePromise;
  }

  async #resolveActiveOnce(): Promise<LiteActiveGeneration> {
    const started = performance.now();
    const now = this.#now();
    this.#metrics.pointerChecks += 1;
    const pointerPath = path.join(this.#dir, LITE_EVENTS_POINTER_FILE);
    let stamp: string | null = null;
    try {
      const stat = await fsp.stat(pointerPath);
      // A replacement pointer can be crafted to keep the size and mtime of the
      // previous one (utimes), so the stamp also carries the inode and the change
      // time: an atomic rename always produces a new inode and a fresh ctime.
      stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    } catch {
      stamp = null;
    }
    const cached = this.#active;
    if (cached && stamp === this.#pointerStamp) {
      // Cache hit must apply the same freshness rule as the direct resolver:
      // a lease that still covers `now` does not keep a stale source servable.
      if (
        cached.status === 'ok' &&
        isLiteGenerationServable(cached.ref, now, this.#maxSourceAgeMs ?? undefined)
      ) {
        return cached;
      }
    }
    this.#pointerStamp = stamp;
    this.#metrics.pointerReloads += 1;
    const resolved = resolveLiteEventsGeneration(
      this.#dir,
      now,
      this.#maxSourceAgeMs != null ? { maxSourceAgeMs: this.#maxSourceAgeMs } : {},
    );
    if (resolved.status !== 'ok') {
      this.#active = { status: resolved.status };
      return this.#active;
    }
    const active: LiteActiveGeneration = {
      status: 'ok',
      source: resolved.source,
      ref: resolved.ref,
      manifest: resolved.manifest,
    };
    this.#active = active;
    const identity = liteGenerationIdentity(resolved.ref);
    if (this.#activeIdentity !== identity) {
      this.#activeIdentity = identity;
      this.#metrics.generationSwitches += 1;
      this.#dropStaleDocuments(identity);
      this.#metrics.lastAdoptMs = Math.round((performance.now() - started) * 1000) / 1000;
    }
    return active;
  }

  #dropStaleDocuments(identity: string): void {
    for (const key of [...this.#cityDocs.keys()]) {
      if (!key.startsWith(`${identity}|`)) this.#forgetCity(key);
    }
    if (this.#facetsIdentity !== identity) {
      this.#facetsDoc = null;
      this.#facetsIdentity = '';
      this.#metrics.pinnedFacetBytes = 0;
    }
  }

  #forgetCity(cacheKey: string): void {
    const entry = this.#cityDocs.get(cacheKey);
    if (!entry) return;
    this.#cityDocs.delete(cacheKey);
    this.#metrics.cachedCityBytes = Math.max(0, this.#metrics.cachedCityBytes - entry.bytes);
  }

  /** Manifest entry for a query `city` key: exact match first, then lowercase slug. */
  cityFileRef(active: Extract<LiteActiveGeneration, { status: 'ok' }>, cityKey: string) {
    const exact = active.manifest.cities[cityKey];
    if (exact) return exact;
    return active.manifest.cities[cityKey.trim().toLowerCase()] ?? null;
  }

  async #readJson(
    ref: LiteGenerationRef,
    file: string,
    expectedSha256: string,
    maxBytes: number,
  ): Promise<{ value: unknown; bytes: number }> {
    const full = path.join(liteEventsGenerationPath(this.#dir, ref), file);
    const raw = await fsp.readFile(full);
    if (raw.length > maxBytes) {
      throw new LiteEventsGenerationError('document_corrupt', `${file} exceeds ${maxBytes} bytes`);
    }
    this.#metrics.bytesRead += raw.length;
    if (liteEventsSha256(raw) !== expectedSha256) {
      throw new LiteEventsGenerationError('document_corrupt', `sha256 mismatch for ${file}`);
    }
    this.#metrics.documentParses += 1;
    try {
      return { value: JSON.parse(raw.toString('utf8')), bytes: raw.length };
    } catch (error) {
      // A digest match with unparsable content is still a corrupt document, not a
      // reader crash: the caller counts it as a fallback instead of throwing a SyntaxError.
      throw new LiteEventsGenerationError(
        'document_corrupt',
        `${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  #rememberCity(cacheKey: string, document: LiteCityDocument, bytes: number): void {
    const existing = this.#cityDocs.get(cacheKey);
    if (existing) {
      this.#cityDocs.delete(cacheKey);
      this.#metrics.cachedCityBytes = Math.max(0, this.#metrics.cachedCityBytes - existing.bytes);
    }
    // Oversized documents are explicit: a document larger than the whole budget is
    // cached alone (evicting everything else) and counted, so a budget that cannot
    // hold it is visible in the metrics instead of silently turning into a cap.
    if (bytes > this.#maxCachedCityBytes) this.#metrics.oversizedCityDocuments += 1;
    // Least-recently-used first: evict while either bound would be exceeded. The
    // document just loaded is always kept, even when it alone exceeds the budget.
    while (
      this.#cityDocs.size > 0 &&
      (this.#cityDocs.size >= this.#maxCachedCities ||
        this.#metrics.cachedCityBytes + bytes > this.#maxCachedCityBytes)
    ) {
      const oldest = this.#cityDocs.keys().next().value;
      if (oldest === undefined) break;
      this.#forgetCity(oldest);
      this.#metrics.cityDocumentEvictions += 1;
    }
    this.#cityDocs.set(cacheKey, { document, bytes });
    this.#metrics.cachedCityBytes += bytes;
  }

  /** Point read of one city document; `null` when the key is unknown to the generation. */
  async loadCityDocument(
    active: Extract<LiteActiveGeneration, { status: 'ok' }>,
    cityKey: string,
  ): Promise<LiteCityDocument | null> {
    const ref = this.cityFileRef(active, cityKey);
    if (!ref) return null;
    const identity = liteGenerationIdentity(active.ref);
    const cacheKey = `${identity}|${ref.file}`;
    const cached = this.#cityDocs.get(cacheKey);
    if (cached) {
      this.#metrics.cityDocumentCacheHits += 1;
      this.#cityDocs.delete(cacheKey);
      this.#cityDocs.set(cacheKey, cached);
      return cached.document;
    }
    const inflight = this.#cityPromises.get(cacheKey);
    if (inflight) return inflight;
    this.#metrics.cityDocumentLoads += 1;
    const promise = (async () => {
      const { value, bytes } = await this.#readJson(
        active.ref,
        ref.file,
        ref.sha256,
        MAX_CITY_DOCUMENT_BYTES,
      );
      const parsed = assertCityDocument(value, ref.file);
      // Do not resurrect a document of a generation that was switched out while loading.
      if (cacheKey.startsWith(`${this.#activeIdentity}|`)) this.#rememberCity(cacheKey, parsed, bytes);
      return parsed;
    })().finally(() => {
      this.#cityPromises.delete(cacheKey);
    });
    this.#cityPromises.set(cacheKey, promise);
    return promise;
  }

  /** Load the national facet index of the active generation (cached per generation identity). */
  async loadFacetsDocument(active: Extract<LiteActiveGeneration, { status: 'ok' }>): Promise<LiteFacetsDocument> {
    const identity = liteGenerationIdentity(active.ref);
    if (this.#facetsDoc && this.#facetsIdentity === identity) {
      this.#metrics.facetDocumentCacheHits += 1;
      return this.#facetsDoc;
    }
    if (this.#facetsPromise && this.#facetsPromiseIdentity === identity) return this.#facetsPromise;
    this.#metrics.facetDocumentLoads += 1;
    this.#facetsPromiseIdentity = identity;
    const promise = (async () => {
      const ref = active.manifest.facets;
      const { value, bytes } = await this.#readJson(active.ref, ref.file, ref.sha256, MAX_FACETS_DOCUMENT_BYTES);
      const parsed = assertFacetsDocument(value, ref.file);
      // A generation switch while loading must not resurrect the old index.
      if (this.#activeIdentity === identity) {
        this.#facetsDoc = parsed;
        this.#facetsIdentity = identity;
        // Pinned, not budgeted: every request counts the `cities` facet against it.
        this.#metrics.pinnedFacetBytes = bytes;
      }
      return parsed;
    })().finally(() => {
      if (this.#facetsPromiseIdentity === identity) this.#facetsPromise = null;
    });
    this.#facetsPromise = promise;
    return promise;
  }

  /** Drop every cached document (tests, manual maintenance). */
  clearCaches(): void {
    this.#cityDocs.clear();
    this.#metrics.cachedCityBytes = 0;
    this.#facetsDoc = null;
    this.#facetsIdentity = '';
    this.#metrics.pinnedFacetBytes = 0;
    this.#pointerStamp = null;
    this.#active = null;
    this.#activeIdentity = '';
  }
}
