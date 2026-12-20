import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { PublicCatalogUnavailableError } from './public-catalog-unavailable.js';
import { PublicReadCacheBusyError } from './public-read-cache-busy.js';
import { createValidatedHandler } from './validated-handler.js';

const dto = readFileSync(new URL('./dto.js', import.meta.url), 'utf8');
const wrapper = dto.slice(dto.indexOf('export async function publicCatalogSessions('), dto.indexOf('function yieldEventLoop()'))
  .replace('export async function', 'async function')
  .replace("await import('./public-catalog.dto.js')", 'await readCanonicalModule()');

function harness(r2: boolean) {
  let canonical: () => Promise<Array<string>> = async () => { throw new Error('private pointer detail'); };
  let calls = 0;
  let inline = 0;
  const ctx = vm.createContext({
    PublicCatalogUnavailableError,
    process: { env: { DAIBILET_PG_TRANSACTIONAL_CATALOG: r2 ? '1' : '0' } },
    console: { warn() {}, error() {}, log() {} },
    adoptCanonicalCatalogSessions: async (sessions: string[]) => {
      ctx.publicCatalogCache = { sessions, expiresAt: Date.now() + 10000 };
    },
    readCanonicalModule: async () => ({
      getPublicCatalogSessions() { calls++; return canonical(); },
      getPublicCatalogLegacyIndexState() { return null; },
    }),
    publicCatalogSessionsFast: async () => { inline++; return ['legacy']; },
    publicCatalogCache: undefined,
    publicCatalogBuildPromise: null,
    lastLegacyCatalogSqlFallbackAt: 0,
    LEGACY_CATALOG_SQL_COOLDOWN_MS: 60000,
  });
  const read = vm.runInContext(wrapper + '\npublicCatalogSessions;', ctx);
  return {
    read: (force = false): Promise<string[]> => read({}, force),
    setCanonical: (next: typeof canonical) => { canonical = next; },
    counts: () => ({ calls, inline }),
  };
}

test('cold R2 shares one failed read, never calls inline SQL, and recovers on the next accepted snapshot', async () => {
  const h = harness(true);
  const failed = await Promise.allSettled(Array.from({ length: 24 }, () => h.read()));
  assert.equal(failed.length, 24);
  assert.ok(failed.every(r => r.status === 'rejected' && r.reason instanceof PublicCatalogUnavailableError
    && r.reason.statusCode === 503 && r.reason.message === 'public_catalog_unavailable'));
  assert.deepEqual(h.counts(), { calls: 1, inline: 0 });
  h.setCanonical(async () => ['committed']);
  assert.deepEqual(await h.read(), ['committed']);
  assert.deepEqual(await h.read(), ['committed']);
  assert.deepEqual(h.counts(), { calls: 2, inline: 0 });
});

test('previous accepted sessions survive a failing canonical refresh; R2 off retains its legacy cold fallback', async () => {
  const h = harness(true);
  h.setCanonical(async () => ['last-known-good']);
  assert.deepEqual(await h.read(), ['last-known-good']);
  h.setCanonical(async () => { throw new Error('private pointer detail'); });
  assert.deepEqual(await h.read(true), ['last-known-good']);
  assert.deepEqual(await h.read(), ['last-known-good']);
  assert.deepEqual(h.counts(), { calls: 2, inline: 0 });
  const legacy = harness(false);
  assert.deepEqual(await legacy.read(), ['legacy']);
  assert.deepEqual(legacy.counts(), { calls: 1, inline: 1 });
});

test('actual catalog routes return 503/no-store rather than reading/caching a static fallback', async () => {
  const server = readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  const extract = (start: string, next: string) => {
    const a = server.indexOf(start);
    const b = server.indexOf(next, a + start.length);
    assert.ok(a > 0 && b > a, start);
    return server.slice(a, b);
  };
  const hasStaticFallback = server.includes('async function withDataFallback(');
  const routes = extract('export async function handleRequest(', 'export function startServer(').replace('export ', '');
  const send = extract('function sendJson(', 'function sendEmpty(');
  const cache = extract('async function withPublicResponseCache(', 'function trimPublicResponseCache(');
  const fallback = hasStaticFallback ? extract('async function withDataFallback(', 'async function withPublicResponseCache(') : '';
  let fallbackReads = 0;
  let failure: Error = new PublicCatalogUnavailableError();
  const entries = new Map();
  const warm = hasStaticFallback
    ? extract('export async function warmPublicCachesLight(', 'export function invalidatePublicCaches(').replace('export ', '')
    : 'const warmPublicCachesLight = null;';
  const { handle, warmLight } = vm.runInNewContext(
    [routes, send, cache, fallback, warm, '({ handle: handleRequest, warmLight: warmPublicCachesLight })'].join('\n'), {
    URL, PublicCatalogUnavailableError, PublicReadCacheBusyError, activeCorsRequest: null, db: {},
    isProtectedPath: () => false, buildCorsHeaders: () => ({}), routeNeedsCredentials: () => false,
    publicResponseCache: entries, publicResponseCacheBuilds: new Map(), PUBLIC_RESPONSE_CACHE_MS: 10000,
    PUBLIC_HTTP_CACHE_CONTROL: 'public, max-age=60', trimPublicResponseCache() {},
    canonicalSearchParams: (params: URLSearchParams) => params.toString(), clearPublicDataCaches() {},
    buildCatalogSessions: async () => { throw failure; },
    buildPublicDestinations: async () => ({}), buildPublicHomePreview: async () => ({}),
    buildPublicStats: async () => ({}), warmPublicCatalogCache: async () => ({}),
    readWindowData: async () => { fallbackReads++; return { sessions: ['static-fixture'] }; },
    filterSessions: (rows: string[]) => ({ sessions: rows }),
    console: { warn() {} },
  });
  const liveTyped = createValidatedHandler(async () => {}, {
    routeHandlers: [async () => { throw new PublicCatalogUnavailableError(); }],
  });
  async function run(handler: typeof liveTyped, url: string) {
    let status = 0;
    let cacheHeader = '';
    let body = '';
    await handler({ method: 'GET', url, headers: { host: 'localhost' } } as any, {
      writeHead(value: number, headers: Record<string, string>) {
        status = value;
        cacheHeader = headers['cache-control'] ?? '';
      },
      end(value: string) { body = value; },
    } as any);
    return { status, cacheHeader, body };
  }
  const refused = { status: 503, cacheHeader: 'no-store', body: '{"error":"public_catalog_unavailable"}' };
  assert.deepEqual(await run(liveTyped, '/api/public/events'), refused);
  assert.deepEqual(await run(handle, '/api/catalog/sessions'), refused);
  if (hasStaticFallback) {
    assert.deepEqual(await run(handle, '/api/public/events?limit=2'), refused);
    assert.deepEqual(await run(handle, '/api/public/events?limit=2&refresh=1'), refused);
    assert.equal(await warmLight('test cold pointer'), null);
    assert.deepEqual(await run(handle, '/api/public/events?limit=50'), refused);
  }
  assert.equal(fallbackReads, 0);
  assert.equal(entries.size, 0);

  failure = new Error('ordinary legacy failure');
  const legacy = await run(handle, '/api/catalog/sessions');
  if (hasStaticFallback) {
    assert.equal(legacy.status, 200);
    assert.deepEqual(JSON.parse(legacy.body), { sessions: ['static-fixture'] });
    assert.equal(fallbackReads, 1);
  } else {
    assert.equal(legacy.status, 500);
    assert.equal(fallbackReads, 0);
  }
});
