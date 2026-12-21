import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));

const LOADER_CALL = /\b(getPublicCatalogSessions|getPublicCatalogSessionsSoft|publicCatalogSessions|loadPublicCatalogRows)\s*\(/g;
const LOADER_DECLARATION = /\b(?:async\s+)?function\s+(getPublicCatalogSessions|getPublicCatalogSessionsSoft|publicCatalogSessions|loadPublicCatalogRows)\s*\(/g;

/**
 * Debt ledger of existing full public-catalog DTO read sites.
 *
 * Any NEW call site (file not listed, or count above the allowed value) fails
 * this guard. The ledger must only shrink: when a prepared index/projection
 * replaces a call, lower the number (or delete the entry). Widening it needs
 * an explicit owner decision for a genuinely national/global operation.
 */
const ALLOWED_FULL_READS: Record<string, { calls: number; reason: string }> = {
  'dto.js': {
    calls: 17,
    reason: 'legacy dto.js builders (home/stats/landings/landings-catalog/landing page/promo/audit); target: prepared projections',
  },
  'public-catalog.dto.ts': {
    calls: 3,
    reason: 'catalog DTO core: soft wrapper, refresh/count path, hydrate helper',
  },
  'public-city.dto.ts': {
    calls: 4,
    reason: 'city flag-off fallback + destinations rebuild; target: city index-first default',
  },
  'public-venue-read.js': {
    calls: 4,
    reason: 'venue PDP/list/sitemap soft fallbacks; target: Places index projection',
  },
};

function countFullReadCalls(source: string): number {
  const calls = source.match(LOADER_CALL)?.length ?? 0;
  const declarations = source.match(LOADER_DECLARATION)?.length ?? 0;
  return calls - declarations;
}

function sourceFiles(): string[] {
  return readdirSync(SRC_DIR)
    .filter((name) => (name.endsWith('.ts') || name.endsWith('.js')) && !/\.test\./.test(name))
    .sort();
}

test('no new full public-catalog DTO read sites outside the shrink-only ledger', () => {
  const violations: string[] = [];
  for (const name of sourceFiles()) {
    const source = readFileSync(join(SRC_DIR, name), 'utf8');
    const calls = countFullReadCalls(source);
    const allowed = ALLOWED_FULL_READS[name];
    if (!allowed && calls > 0) {
      violations.push(`${name}: ${calls} full-catalog read call(s), not in ledger`);
      continue;
    }
    if (allowed && calls > allowed.calls) {
      violations.push(`${name}: ${calls} full-catalog read call(s) > allowed ${allowed.calls} (${allowed.reason})`);
    }
  }
  assert.deepEqual(
    violations,
    [],
    'Narrow routes must read prepared indexes/projections instead of the full public catalog. ' +
      'Fix the code; do not widen the ledger without an owner-approved global consumer.\n' +
      violations.join('\n'),
  );
});

test('ledger entries stay in sync with real sources (remove stale entries when calls disappear)', () => {
  for (const [name, entry] of Object.entries(ALLOWED_FULL_READS)) {
    const source = readFileSync(join(SRC_DIR, name), 'utf8');
    const calls = countFullReadCalls(source);
    assert.ok(
      calls > 0,
      `${name} no longer calls full-catalog loaders (${calls}) - update or remove the ledger entry (${entry.reason})`,
    );
  }
});
