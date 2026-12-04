export function countDailyEditorialJobs(manifests, claims, utcDate) {
  const countedLeases = new Set();
  let total = 0;
  for (const manifest of manifests) {
    if (typeof manifest.generatedAt !== 'string' || manifest.generatedAt.slice(0, 10) !== utcDate) continue;
    if (!Number.isInteger(manifest.taskCount) || manifest.taskCount < 0) throw new Error('Invalid taskCount in a daily editorial manifest');
    total += manifest.taskCount;
    if (manifest.leaseId) countedLeases.add(manifest.leaseId);
  }
  for (const claim of claims) {
    if (typeof claim.startedAt === 'string' && claim.startedAt.slice(0, 10) === utcDate && !countedLeases.has(claim.claimId)) {
      total += Array.isArray(claim.eventPageIds) ? claim.eventPageIds.length : 0;
    }
  }
  return total;
}
