/**
 * DAIBILET Lite (Events read path): flag, fallback bookkeeping and wiring.
 *
 * `DAIBILET_LITE_EVENTS=1` enables the Lite reader (default OFF). While the
 * flag is off the service never touches the generation directory: the R2 path
 * is served as before. While it is on, every request either is served from the
 * active Lite generation or falls back to R2, and the fallback reason is
 * counted and logged (the fallback cost is never hidden).
 */
import path from 'node:path';
import { resolveProjectRoot } from './project-root.js';
import { buildPublicCatalogDto } from './public-catalog.dto.js';
import { classifyLiteEventsQuery, readLiteEventsCatalog } from './lite-events-reader.js';
import { LiteEventsGenerationStore, type LiteEventsStoreMetrics } from './lite-events-store.js';
import type { PublicCatalogDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';

export const LITE_EVENTS_FLAG_ENV = 'DAIBILET_LITE_EVENTS';
export const LITE_EVENTS_DIR_ENV = 'DAIBILET_LITE_EVENTS_DIR';
/** Ops knob: byte budget of the cached city documents (see `LiteEventsGenerationStore`). */
export const LITE_EVENTS_CACHE_BYTES_ENV = 'DAIBILET_LITE_EVENTS_CACHE_BYTES';

export function isLiteEventsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env[LITE_EVENTS_FLAG_ENV] ?? '').trim() === '1';
}

export function resolveLiteEventsDir(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = String(env[LITE_EVENTS_DIR_ENV] ?? '').trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(resolveProjectRoot(import.meta.url), 'var', 'cache', 'lite-events');
}

export function resolveLiteEventsCacheBytes(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw = Number(String(env[LITE_EVENTS_CACHE_BYTES_ENV] ?? '').trim());
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : undefined;
}

export interface LiteEventsCatalogServiceMetrics {
  /** Requests served by R2 while the Lite flag is off. */
  flagOff: number;
  servedLite: number;
  fallbackUnsupportedQuery: number;
  fallbackUnsupportedReasons: Record<string, number>;
  fallbackNoGeneration: number;
  fallbackGenerationReasons: Record<string, number>;
  fallbackError: number;
  lastFallbackReason: string | null;
}

export interface LiteEventsCatalogServiceOptions {
  legacy?: (query: PublicCatalogQuery) => Promise<PublicCatalogDto>;
  enabled?: () => boolean;
  dir?: string;
  store?: LiteEventsGenerationStore;
  /** Byte budget of the cached city documents; falls back to the env knob. */
  maxCachedCityBytes?: number;
  warn?: (message: string) => void;
  warningIntervalMs?: number;
  now?: () => Date;
}

export interface LiteEventsCatalogService {
  buildCatalog(query: PublicCatalogQuery): Promise<PublicCatalogDto>;
  getMetrics(): LiteEventsCatalogServiceMetrics & { store: LiteEventsStoreMetrics };
  store: LiteEventsGenerationStore;
  enabled(): boolean;
}

export function createLiteEventsCatalogService(
  options: LiteEventsCatalogServiceOptions = {},
): LiteEventsCatalogService {
  const legacy = options.legacy ?? buildPublicCatalogDto;
  const enabled = options.enabled ?? (() => isLiteEventsEnabled());
  const maxCachedCityBytes = options.maxCachedCityBytes ?? resolveLiteEventsCacheBytes();
  const store = options.store
    ?? new LiteEventsGenerationStore({
      dir: options.dir ?? resolveLiteEventsDir(),
      ...(maxCachedCityBytes ? { maxCachedCityBytes } : {}),
      ...(options.now ? { now: () => options.now!().getTime() } : {}),
    });
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const warningIntervalMs = Math.max(0, options.warningIntervalMs ?? 10_000);
  const metrics: LiteEventsCatalogServiceMetrics = {
    flagOff: 0,
    servedLite: 0,
    fallbackUnsupportedQuery: 0,
    fallbackUnsupportedReasons: {},
    fallbackNoGeneration: 0,
    fallbackGenerationReasons: {},
    fallbackError: 0,
    lastFallbackReason: null,
  };
  let lastWarnAt = 0;

  const warnRateLimited = (message: string): void => {
    const now = Date.now();
    if (lastWarnAt && now - lastWarnAt < warningIntervalMs) return;
    lastWarnAt = now;
    warn(message);
  };

  async function buildCatalog(query: PublicCatalogQuery): Promise<PublicCatalogDto> {
    if (!enabled()) {
      metrics.flagOff += 1;
      return legacy(query);
    }
    const support = classifyLiteEventsQuery(query);
    if (!support.supported) {
      metrics.fallbackUnsupportedQuery += 1;
      metrics.fallbackUnsupportedReasons[support.reason] = (metrics.fallbackUnsupportedReasons[support.reason] ?? 0) + 1;
      metrics.lastFallbackReason = `query:${support.reason}`;
      return legacy(query);
    }
    try {
      const active = await store.resolveActive();
      if (active.status !== 'ok') {
        metrics.fallbackNoGeneration += 1;
        metrics.fallbackGenerationReasons[active.status] = (metrics.fallbackGenerationReasons[active.status] ?? 0) + 1;
        metrics.lastFallbackReason = `generation:${active.status}`;
        warnRateLimited(`lite events fallback to R2: generation ${active.status}`);
        return legacy(query);
      }
      const [cityDocument, facets] = await Promise.all([
        store.loadCityDocument(active, support.city),
        store.loadFacetsDocument(active),
      ]);
      const payload = readLiteEventsCatalog({
        query,
        cityRows: cityDocument?.rows ?? [],
        facetRows: facets.rows,
        dict: facets.dict,
      });
      metrics.servedLite += 1;
      return payload;
    } catch (error) {
      metrics.fallbackError += 1;
      metrics.lastFallbackReason = `error:${error instanceof Error ? error.name : 'unknown'}`;
      warnRateLimited(
        `lite events fallback to R2: ${error instanceof Error ? error.message : String(error)}`,
      );
      return legacy(query);
    }
  }

  return {
    buildCatalog,
    getMetrics: () => ({ ...metrics, store: store.metrics }),
    store,
    enabled,
  };
}
