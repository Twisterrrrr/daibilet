/**
 * Post catalog-sync cache step for the standalone catalog. Delivery roles
 * leave the completed cut and consumer refresh to the admission pipeline.
 *
 * 1) Next ISR revalidate (home/catalog tags)
 * 2) API in-process invalidate + light|full warm via /api/internal/public-cache
 * 3) INC.504.4: rebuild public catalog DTO disk snapshot (outside daibilet-web)
 *
 * Env:
 *   TC_CATALOG_SYNC_FULL_WARM=1  → warm=full (nightly opt-in)
 *   otherwise warm=light
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { revalidateNextHome } from '../apps/backend/src/revalidate-next-home.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reason = process.argv.includes('--full') || process.env.TC_CATALOG_SYNC_FULL_WARM === '1'
  ? 'tc-catalog-sync-full'
  : 'tc-catalog-sync-light';
const warm =
  process.argv.includes('--full') ||
  ['1', 'true', 'yes', 'on', 'full'].includes(String(process.env.TC_CATALOG_SYNC_FULL_WARM || '').toLowerCase())
    ? 'full'
    : 'light';

async function main() {
  const role = process.env.DAIBILET_CATALOG_DELIVERY_ROLE || '';
  if (role && role !== 'producer' && role !== 'consumer') {
    throw new Error('Invalid DAIBILET_CATALOG_DELIVERY_ROLE');
  }
  const transactional = process.env.DAIBILET_PG_TRANSACTIONAL_CATALOG === '1';
  if (role || transactional) {
    // A provider sync is not proof that Events, Places and media share a cut.
    // The cut builder hands off to delivery; refresh belongs after admission.
    const reason = role === 'producer' ? 'awaiting_completed_cut' : 'awaiting_catalog_admission';
    console.log(JSON.stringify({ event: 'catalog_post_sync', ok: true, skipped: true, role: role || null, reason }));
    return;
  }

  const nextResult = await revalidateSyncedEventPages(reason);
  const homeResult = await revalidateNextHome(reason);
  const apiResult = await warmApiCaches(warm, reason);
  const diskResult = rebuildCatalogDtoDisk(reason);
  const nginxResult = purgeNginxProxyCache();
  console.log(
    JSON.stringify(
      {
        ok:
          Boolean(nextResult?.ok || nextResult?.skipped) &&
          Boolean(homeResult?.ok || homeResult?.skipped) &&
          Boolean(apiResult?.ok || apiResult?.skipped) &&
          Boolean(diskResult?.ok || diskResult?.skipped),
        warm,
        eventPages: nextResult,
        next: homeResult,
        api: apiResult,
        catalogDtoDisk: diskResult,
        nginx: nginxResult,
      },
      null,
      2,
    ),
  );
  if (apiResult?.ok === false && !apiResult?.skipped) {
    process.exitCode = 1;
  }
  if (diskResult?.ok === false && !diskResult?.skipped) {
    process.exitCode = 1;
  }
}

/**
 * After tc:sync --ids, revalidate specific event HTML so STAND_BY/closed slots
 * do not linger in ISR + nginx (home tags alone leave /events/[slug] stale).
 * Env: TC_REVALIDATE_EVENT_SLUGS=slug1,slug2
 */
async function revalidateSyncedEventPages(warmReason) {
  const raw = String(process.env.TC_REVALIDATE_EVENT_SLUGS || '').trim();
  if (!raw) return { ok: true, skipped: true, reason: 'no_event_slugs' };
  const slugs = [...new Set(raw.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean))].slice(0, 40);
  if (!slugs.length) return { ok: true, skipped: true, reason: 'no_event_slugs' };

  const { revalidateNextEventPage } = await import('../apps/backend/src/revalidate-next-blog.js');
  const results = [];
  for (const slug of slugs) {
    results.push(await revalidateNextEventPage({ slug, reason: `${warmReason}:${slug}` }));
  }
  const failed = results.filter((row) => row && row.ok === false && !row.skipped);
  return {
    ok: failed.length === 0,
    slugs,
    results,
  };
}

/** Drop nginx HTML proxy_cache so closed slots cannot stick behind Next revalidate. */
function purgeNginxProxyCache() {
  if (process.platform === 'win32') return { ok: true, skipped: true, reason: 'windows' };
  const dir = process.env.DAIBILET_NGINX_PROXY_CACHE_DIR || '/var/cache/nginx/daibilet';
  if (!existsSync(dir)) return { ok: true, skipped: true, reason: 'no_cache_dir' };
  try {
    for (const name of readdirSync(dir)) {
      rmSync(path.join(dir, name), { recursive: true, force: true });
    }
    console.log(`[post-catalog-sync-warm] purged nginx proxy_cache ${dir}`);
    return { ok: true, purged: dir };
  } catch (error) {
    console.warn('[post-catalog-sync-warm] nginx purge failed:', error);
    return { ok: false, error: String(error?.message || error) };
  }
}

function rebuildCatalogDtoDisk(warmReason) {
  const script = path.join(rootDir, 'scripts', 'rebuild-public-catalog-dto-cache.mjs');
  const tsxName = process.platform === 'win32' ? 'tsx.cmd' : 'tsx';
  const tsxBin = [
    path.join(rootDir, 'apps', 'backend', 'node_modules', '.bin', tsxName),
    path.join(rootDir, 'node_modules', '.bin', tsxName),
    path.join(rootDir, 'apps', 'web', 'node_modules', '.bin', tsxName),
  ].find((candidate) => existsSync(candidate));
  const snapshotPath = process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE
    || path.join(rootDir, 'var', 'cache', 'public-catalog-dto.json');
  const lock = process.env.DAIBILET_CATALOG_REBUILD_LOCK || `${snapshotPath}.lock`;
  mkdirSync(path.dirname(lock), { recursive: true });

  if (!tsxBin) {
    return { ok: false, status: 127, stderr: 'tsx not found under apps/backend, root, or apps/web node_modules' };
  }

  // Prefer flock on Linux so we don't stack with cron child rebuilds.
  const useFlock = process.platform !== 'win32';
  const command = useFlock ? 'flock' : tsxBin;
  const args = useFlock
    ? ['-n', lock, 'timeout', '--kill-after=15s', '180s', tsxBin, script, `--reason=${warmReason}`]
    : [script, `--reason=${warmReason}`];

  const result = spawnSync(command, args, {
    cwd: rootDir,
    env: {
      ...process.env,
      DAIBILET_CATALOG_REBUILD_MODE: 'inline',
      DAIBILET_CATALOG_REBUILD_LOCKED: useFlock ? '1' : '',
      DAIBILET_WEB_PORT: '',
      NEXT_RUNTIME: '',
    },
    encoding: 'utf8',
  });

  if (useFlock && result.status === 1 && !result.stdout && !result.stderr) {
    // flock -n failed: another rebuild holds the lock - OK for sync path.
    console.log('[post-catalog-sync-warm] catalog DTO disk rebuild skipped (lock busy)');
    return { ok: true, skipped: true, reason: 'lock_busy' };
  }
  if (result.status !== 0) {
    console.warn('[post-catalog-sync-warm] catalog DTO disk rebuild failed:', result.stderr || result.stdout);
    return { ok: false, status: result.status, stderr: result.stderr, stdout: result.stdout };
  }
  console.log('[post-catalog-sync-warm] catalog DTO disk OK:', (result.stdout || '').trim());
  return { ok: true, stdout: result.stdout };
}

async function warmApiCaches(warmMode, warmReason) {
  const secret = process.env.DAIBILET_NEXT_REVALIDATE_SECRET?.trim();
  const base = (process.env.DAIBILET_API_INTERNAL_URL || process.env.PUBLIC_API_URL || 'http://127.0.0.1:4000').replace(
    /\/$/,
    '',
  );
  if (!secret) {
    console.warn('[post-catalog-sync-warm] DAIBILET_NEXT_REVALIDATE_SECRET missing — skip API warm');
    return { ok: false, skipped: true, reason: 'missing_secret' };
  }

  const response = await fetch(`${base}/api/internal/public-cache`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify({ warm: warmMode, reason: warmReason }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.warn(`[post-catalog-sync-warm] API HTTP ${response.status}:`, payload);
    return { ok: false, status: response.status, payload };
  }
  console.log('[post-catalog-sync-warm] API OK:', payload);
  return { ok: true, payload };
}

main().catch((error) => {
  console.error('[post-catalog-sync-warm] failed:', error);
  process.exitCode = 1;
});
