/* eslint-disable @typescript-eslint/no-require-imports */
const { spawn } = require('node:child_process');
const path = require('node:path');

/**
 * Schedule the existing EventPage register generator after a successful
 * catalog/editorial write. Local baseline databases are intentionally skipped.
 */
function scheduleEditorialRegistryRefresh(rootDir, reason = 'catalog/editorial update', env = process.env) {
  const connectionString = env.EVENT_MAP_DATABASE_URL || env.DATABASE_URL || '';
  let databaseName = '';
  try {
    databaseName = decodeURIComponent(new URL(connectionString).pathname.replace(/^\//u, ''));
  } catch {
    // Do not infer production from a malformed or absent DSN.
  }
  if (databaseName !== 'daibilet') {
    return { ok: true, skipped: true, reason: 'not_production_database' };
  }

  const script = path.join(rootDir, 'scripts', 'build-active-rewrites-register.mjs');
  const child = spawn(process.execPath, [script], {
    cwd: rootDir,
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.once('error', (error) => {
    console.warn(`[editorial-register] rebuild could not start after ${reason}:`, error.message);
  });
  child.unref();
  console.log(`[editorial-register] rebuild scheduled after ${reason}`);
  return { ok: true, scheduled: true };
}

/** The global queue belongs to a successful, complete catalogue synchronization.
 * A targeted refresh or incomplete result cannot authorize a new full diff. */
function refreshAfterCompleteCatalogImport({rootDir,stats,fullSnapshot,reason,refresh=scheduleEditorialRegistryRefresh}){
  if(fullSnapshot!==true||stats?.partial!==false)return {ok:true,skipped:true,reason:'catalog_not_complete'};
  return refresh(rootDir,reason);
}
module.exports = { scheduleEditorialRegistryRefresh, refreshAfterCompleteCatalogImport };
