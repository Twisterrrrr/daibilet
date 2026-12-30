import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./post-catalog-sync-warm.mjs', import.meta.url));

function runPostSync(t, { role = '', transactional = '0' }) {
  const directory = mkdtempSync(join(tmpdir(), 'catalog-post-sync-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cache = join(directory, 'cache');
  // A rebuild would create this directory when resolving its lock path.
  const result = spawnSync(process.execPath, [script], {
    env: {
      ...process.env,
      DAIBILET_CATALOG_DELIVERY_ROLE: role,
      DAIBILET_PG_TRANSACTIONAL_CATALOG: transactional,
      DAIBILET_PUBLIC_CATALOG_DISK_CACHE: join(cache, 'dto.json'),
      DAIBILET_CATALOG_REBUILD_LOCK: join(cache, 'dto.lock'),
      DAIBILET_NGINX_PROXY_CACHE_DIR: cache,
      DAIBILET_NEXT_REVALIDATE_SECRET: '',
      TC_REVALIDATE_EVENT_SLUGS: '',
    },
    encoding: 'utf8',
    timeout: 5_000,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(existsSync(cache), false);
  return result;
}

for (const [name, role, transactional, reason] of [
  ['producer waits for a completed cut', 'producer', '0', 'awaiting_completed_cut'],
  ['consumer waits for admission', 'consumer', '1', 'awaiting_catalog_admission'],
  ['consumer without pointer mode still skips local rebuild', 'consumer', '0', 'awaiting_catalog_admission'],
  ['transactional reader without explicit role waits for admission', '', '1', 'awaiting_catalog_admission'],
]) {
  test(name, (t) => {
    const result = runPostSync(t, { role, transactional });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), {
      event: 'catalog_post_sync',
      ok: true,
      skipped: true,
      role: role || null,
      reason,
    });
  });
}

test('invalid delivery role fails before touching the local catalog cache', (t) => {
  const result = runPostSync(t, { role: 'unrecognized' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid DAIBILET_CATALOG_DELIVERY_ROLE/);
});
