/**
 * DAIBILET Lite (Events read path): in-process generation store.
 *
 * Keeps one active generation and lazily loads only the requested city document
 * (point read). Every document is verified against the manifest sha256 before
 * it is parsed, and a cache entry never outlives its generation: on a switch
 * the previous generation's documents are dropped, so two generations are not
 * kept alive at the same time. Pointer re-checks are single-flight and gated by
 * a stat of `pointer.json`.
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
  liteEventsSha256,
  liteGenerationIdentity,
  type LiteCityDocument,
  type LiteEventsManifest,
  type LiteFacetsDocument,
  type LiteEventsDict,
  type LiteGenerationRef,
} from './lite-events-types.js';

const MAX_CITY_DOCUMENT_BYTES = 32 * 1024 * 1024;
const MAX_FACETS_DOCUMENT_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_CACHED_CITIES = 8;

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
}

export interface LiteEventsStoreOptions {
  dir: string;
  now?: () => number;
  /** Parsed city documents kept in memory for the active generation. */
  maxCachedCities?: number;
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
  const dict = doc.dict as Partial<LiteEventsDict> | undefined;
  if (dict !== undefined) {
    if (
      dict === null ||
      typeof dict !== 'object' ||
      !Array.isArray(dict.destinations) ||
      !Array.isArray(dict.destinationRank) ||
      !Array.isArray(dict.categories) ||
      !Array.isArray(dict.categoryRank) ||
      !Array.isArray(dict.subcategories) ||
      !Array.isArray(dict.subcategoryRank) ||
      !Array.isArray(dict.lists) ||
      !Array.isArray(dict.listRank) ||
      !Array.isArray(dict.landingSlugs) ||
      !Array.isArray(dict.landingLcRank) ||
      !Array.isArray(dict.landingTitles) ||
      !Array.isArray(dict.timeZones) ||
      typeof dict.landingRaw !== 'object' ||
      dict.landingRaw === null ||
      typeof dict.landingLc !== 'object' ||
      dict.landingLc === null ||
      typeof dict.tokens !== 'object' ||
      dict.tokens === null
    ) {
      throw new LiteEventsGenerationError('document_corrupt', `facets document ${file} has no usable index dictionary`);
    }
  }
  return doc as LiteFacetsDocument;
}

export class LiteEventsGenerationStore {
  readonly #dir: string;
  readonly #now: () => number;
  readonly #maxCachedCities: number;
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
  };
  #pointerStamp: string | null = null;
  #active: LiteActiveGeneration | null = null;
  #resolvePromise: Promise<LiteActiveGeneration> | null = null;
  /** Full identity (`sequence|manifestSha256`) of the generation the caches belong to. */
  #activeIdentity = '';
  #cityDocs = new Map<string, LiteCityDocument>();
  #cityPromises = new Map<string, Promise<LiteCityDocument | null>>();
  #facetsDoc: LiteFacetsDocument | null = null;
  #facetsIdentity = '';
  #facetsPromise: Promise<LiteFacetsDocument> | null = null;
  #facetsPromiseIdentity = '';

  constructor(options: LiteEventsStoreOptions) {
    this.#dir = options.dir;
    this.#now = options.now ?? (() => Date.now());
    this.#maxCachedCities = Math.max(1, options.maxCachedCities ?? DEFAULT_MAX_CACHED_CITIES);
    this.#maxSourceAgeMs = options.maxSourceAgeMs;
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
      if (!key.startsWith(`${identity}|`)) this.#cityDocs.delete(key);
    }
    if (this.#facetsIdentity !== identity) {
      this.#facetsDoc = null;
      this.#facetsIdentity = '';
    }
  }

  /** Manifest entry for a query `city` key: exact match first, then lowercase slug. */
  cityFileRef(active: Extract<LiteActiveGeneration, { status: 'ok' }>, cityKey: string) {
    const exact = active.manifest.cities[cityKey];
    if (exact) return exact;
    return active.manifest.cities[cityKey.trim().toLowerCase()] ?? null;
  }

  async #readJson(ref: LiteGenerationRef, file: string, expectedSha256: string, maxBytes: number): Promise<unknown> {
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
      return JSON.parse(raw.toString('utf8'));
    } catch (error) {
      // A digest match with unparsable content is still a corrupt document, not a
      // reader crash: the caller counts it as a fallback instead of throwing a SyntaxError.
      throw new LiteEventsGenerationError(
        'document_corrupt',
        `${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  #rememberCity(cacheKey: string, document: LiteCityDocument): void {
    while (this.#cityDocs.size >= this.#maxCachedCities) {
      const oldest = this.#cityDocs.keys().next().value;
      if (oldest === undefined) break;
      this.#cityDocs.delete(oldest);
    }
    this.#cityDocs.set(cacheKey, document);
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
      return cached;
    }
    const inflight = this.#cityPromises.get(cacheKey);
    if (inflight) return inflight;
    this.#metrics.cityDocumentLoads += 1;
    const promise = (async () => {
      const parsed = assertCityDocument(
        await this.#readJson(active.ref, ref.file, ref.sha256, MAX_CITY_DOCUMENT_BYTES),
        ref.file,
      );
      // Do not resurrect a document of a generation that was switched out while loading.
      if (cacheKey.startsWith(`${this.#activeIdentity}|`)) this.#rememberCity(cacheKey, parsed);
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
      const parsed = assertFacetsDocument(
        await this.#readJson(active.ref, ref.file, ref.sha256, MAX_FACETS_DOCUMENT_BYTES),
        ref.file,
      );
      // A generation switch while loading must not resurrect the old index.
      if (this.#activeIdentity === identity) {
        this.#facetsDoc = parsed;
        this.#facetsIdentity = identity;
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
    this.#facetsDoc = null;
    this.#facetsIdentity = '';
    this.#pointerStamp = null;
    this.#active = null;
    this.#activeIdentity = '';
  }
}
