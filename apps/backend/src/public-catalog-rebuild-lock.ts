import { spawn } from 'node:child_process';
import { chmodSync, closeSync, mkdirSync, openSync, statSync } from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { resolveCatalogRebuildLockPath } from './public-catalog-disk-cache.js';

const LOCKED_ENV = 'DAIBILET_CATALOG_REBUILD_LOCKED';

export class PublicCatalogRebuildLockBusyError extends Error {
  constructor(lockPath: string) {
    super(`Public catalog rebuild lock is already held: ${lockPath}`);
    this.name = 'PublicCatalogRebuildLockBusyError';
  }
}

/** Cross-process exclusion for inline rebuilds; wrappers mark an existing flock. */
export async function withPublicCatalogRebuildLock<T>(work: () => Promise<T>): Promise<T> {
  if (process.env[LOCKED_ENV] === '1' || process.platform === 'win32') return work();

  const lockPath = resolveCatalogRebuildLockPath();
  mkdirSync(path.dirname(lockPath), { recursive: true });
  const lockFd = openSync(lockPath, 'a', 0o666);
  try {
    // The lock contains no data; shared write access lets root API/cron and
    // the deploy account coordinate on the same inode under the shared cache dir.
    if ((statSync(lockPath).mode & 0o777) !== 0o666) chmodSync(lockPath, 0o666);
  } finally {
    closeSync(lockFd);
  }
  const lockProcess = spawn(
    'flock',
    ['-n', lockPath, 'sh', '-c', 'printf "__CATALOG_LOCKED__\\n"; cat >/dev/null'],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );

  let output = '';
  let stderr = '';
  let acquired = false;
  let resolveAcquired!: () => void;
  let rejectAcquired!: (error: Error) => void;
  const acquiredPromise = new Promise<void>((resolve, reject) => {
    resolveAcquired = resolve;
    rejectAcquired = reject;
  });

  lockProcess.stdout.setEncoding('utf8');
  lockProcess.stdout.on('data', (chunk: string) => {
    output += chunk;
    if (!acquired && output.includes('__CATALOG_LOCKED__')) {
      acquired = true;
      resolveAcquired();
    }
  });
  lockProcess.stderr.setEncoding('utf8');
  lockProcess.stderr.on('data', (chunk: string) => { stderr += chunk; });
  lockProcess.once('error', (error) => rejectAcquired(error));
  lockProcess.once('close', (code) => {
    if (!acquired) {
      rejectAcquired(code === 1
        ? new PublicCatalogRebuildLockBusyError(lockPath)
        : new Error(`Could not acquire catalog rebuild lock (${code}): ${stderr.trim()}`));
    }
  });

  await acquiredPromise;
  try {
    return await work();
  } finally {
    lockProcess.stdin.end();
    await once(lockProcess, 'close');
  }
}
