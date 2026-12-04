import test from 'node:test';
import assert from 'node:assert/strict';
import { countDailyEditorialJobs } from './editorial-daily-limit.mjs';

test("daily cap counts today's manifests and active unmanifested claims once", () => {
  const count = countDailyEditorialJobs([
    { generatedAt: '2026-12-03T09:00:00.000Z', taskCount: 25, leaseId: 'lease-a' },
    { generatedAt: '2026-12-02T23:00:00.000Z', taskCount: 40, leaseId: 'lease-yesterday' },
  ], [
    { claimId: 'lease-a', startedAt: '2026-12-03T09:00:00.000Z', eventPageIds: Array(25).fill('page') },
    { claimId: 'lease-b', startedAt: '2026-12-03T11:00:00.000Z', eventPageIds: ['page-26', 'page-27'] },
    { claimId: 'lease-old', startedAt: '2026-12-02T22:00:00.000Z', eventPageIds: ['page-old'] },
  ], '2026-12-03');
  assert.equal(count, 27);
});

test('daily count rejects a malformed manifest task count', () => {
  assert.throws(() => countDailyEditorialJobs([
    { generatedAt: '2026-12-03T09:00:00.000Z', taskCount: -1 },
  ], [], '2026-12-03'), /Invalid taskCount/u);
});
