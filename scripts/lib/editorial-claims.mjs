import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export async function acquireEditorialRegistryLock(editorialDir, timeoutMs = 30_000) {
  mkdirSync(editorialDir, { recursive: true });
  const lockPath = path.join(editorialDir, '.rewrite-register.lock');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const fd = openSync(lockPath, 'wx');
      writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      return () => { try { closeSync(fd); } finally { try { unlinkSync(lockPath); } catch {} } };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      await sleep(250);
    }
  }
  throw new Error(`Another editorial registry/transfer process holds the lock: ${lockPath}`);
}

function claimsPath(editorialDir) {
  return path.join(editorialDir, 'work', 'rewrite-claims.json');
}

function activeClaims(editorialDir) {
  const file = claimsPath(editorialDir);
  if (!existsSync(file)) throw new Error('Editorial claim file is missing');
  let parsed;
  try { parsed = JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw new Error('Editorial claim file is invalid JSON'); }
  const now = Date.now();
  return { file, claims: (Array.isArray(parsed.claims) ? parsed.claims : [])
    .filter((claim) => new Date(claim.expiresAt).getTime() > now) };
}

export function assertActiveEditorialClaim(editorialDir, transfer) {
  const claimId = transfer.manifest.leaseId;
  if (typeof claimId !== 'string' || !claimId) throw new Error('Task manifest is missing its registry lease ID');
  const { claims } = activeClaims(editorialDir);
  const claim = claims.find((item) => item.claimId === claimId);
  if (!claim) throw new Error('Editorial lease is missing or expired; re-export this batch before importing');
  const leasedIds = new Set(claim.eventPageIds || []);
  const unleased = transfer.tasks.find((task) => !leasedIds.has(task.eventPageId));
  if (unleased) throw new Error(`EventPage is not covered by the active lease: ${unleased.eventPageId}`);
  return claimId;
}

export function releaseEditorialClaim(editorialDir, claimId) {
  const { file, claims } = activeClaims(editorialDir);
  if (!claims.some((claim) => claim.claimId === claimId)) throw new Error('Editorial lease expired before it could be released');
  const remaining = claims.filter((claim) => claim.claimId !== claimId);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ updatedAt: new Date().toISOString(), claims: remaining }, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}
