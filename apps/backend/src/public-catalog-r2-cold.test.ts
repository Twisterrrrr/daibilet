import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { PublicCatalogUnavailableError } from './public-catalog-unavailable.js';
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

test('controlled failure is 503/no-store with a stable public body on typed and legacy boundaries', async () => {
  const server = readFileSync(new URL('./server.js', import.meta.url), 'utf8');
  const start = server.indexOf('if (error instanceof PublicCatalogUnavailableError)');
  assert.ok(start > 0);
  const end = server.indexOf('    sendJson(\n', start);
  assert.ok(end > start);
  const branch = vm.runInNewContext(`(error, response, sendJson) => { ${server.slice(start, end)} }`, {
    PublicCatalogUnavailableError,
  });
  const base = server.indexOf('function sendJson(');
  assert.ok(base > 0);
  const sendLegacy = vm.runInNewContext('(' + server.slice(base, server.indexOf('function sendPublicJson(', base)).trim() + ')', {
    activeCorsRequest: null, buildCorsHeaders: () => ({}), routeNeedsCredentials: () => false,
  });
  const liveTyped = createValidatedHandler(async () => {}, {
    routeHandlers: [async () => { throw new PublicCatalogUnavailableError(); }],
  });
  for (const send of [
    (response: any) => branch(new PublicCatalogUnavailableError(), response, sendLegacy),
    (response: any) => liveTyped({ method: 'GET', url: '/api/public/catalog', headers: { host: 'localhost' } } as any, response),
  ]) {
    let status = 0;
    let cache = '';
    let result = '';
    await send({
      writeHead(value: number, headers: Record<string, string>) { status = value; cache = headers['cache-control'] ?? ''; },
      end(body: string) { result = body; },
    });
    assert.equal(status, 503);
    assert.equal(cache, 'no-store');
    assert.equal(result, '{"error":"public_catalog_unavailable"}');
  }
});
