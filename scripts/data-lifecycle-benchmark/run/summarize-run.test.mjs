import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./summarize-run.mjs', import.meta.url));
const stages = ['sql_catalog_rows', 'sql_pinned_event_ids', 'collect_city_hubs', 'map_catalog_rows', 'group_dedupe_filter', 'ratings', 'eventpage_slugs', 'serialize_indexes', 'adopt_memory_cache', 'write_disk_snapshot', 'load_previous_snapshot', 'serialize_snapshot_json', 'write_temporary_file', 'atomic_rename'];

function runSummary({ workerTimestampMs = 1000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlbench-summary-test-'));
  const apiPid = 101;
  const workerPid = 202;
  const cgroup = { cgroupScope: '0:1234', cgroupPath: '/sys/fs/cgroup/test-api', cgroupMemoryCurrentBytes: 300, cgroupMemoryPeakBytes: 400, cgroupCpuUsageUs: 50 };
  const nodeRow = (pid, role, timestampMs, rssBytes) => ({ source: 'node-preload', runId: 'test', pid, role, timestampMs, rssBytes, heapUsedBytes: 10, externalBytes: 2, arrayBuffersBytes: 1, cpuUserDeltaUs: 5, cpuSystemDeltaUs: 1 });
  const processRow = (pid, role, timestampMs, rssBytes, pssBytes) => ({ source: 'linux-proc', runId: 'test', pid, role, timestampMs, rssBytes, pssBytes, ...cgroup });
  const apiNode = nodeRow(apiPid, 'api', 1100, 100);
  const workerNode = nodeRow(workerPid, 'worker', workerTimestampMs + 20, 150);
  const fileRows = [apiNode, workerNode, ...stages.map((stage) => ({ source: 'worker-stage', event: 'public_catalog_rebuild_stage', stage }))];
  fs.writeFileSync(path.join(dir, `node-${apiPid}.jsonl`), `${JSON.stringify(apiNode)}\n`);
  fs.writeFileSync(path.join(dir, `node-${workerPid}.jsonl`), `${JSON.stringify(workerNode)}\n${fileRows.slice(2).map(JSON.stringify).join('\n')}\n`);
  fs.writeFileSync(path.join(dir, 'linux-processes.jsonl'), [
    processRow(apiPid, 'api', 1000, 100, 20),
    processRow(workerPid, 'worker', workerTimestampMs, 150, 30),
  ].map(JSON.stringify).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'driver.jsonl'), `${JSON.stringify({ event: 'profile_complete', ok: true })}\n`);
  const result = spawnSync(process.execPath, [script, dir], { encoding: 'utf8', env: { ...process.env, DL_BENCH_EXPECTED_UPDATES: '0' } });
  return { dir, result };
}

test('pairs API and worker only at one exact proc-sampler timestamp', () => {
  const { dir, result } = runSummary();
  try {
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(fs.readFileSync(path.join(dir, 'run-summary.json'), 'utf8'));
    assert.equal(summary.sourceSamples.exactlySynchronizedApiWorkerSamples, 1);
    assert.equal(summary.peaksMiB.apiPlusWorkerAligned.pss, 50 / 1048576);
    assert.equal(summary.peaksMiB.apiContainerCgroupMemory.currentMax, 300 / 1048576);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('rejects two process samples that share a 250ms bucket but have different timestamps', () => {
  const { dir, result } = runSummary({ workerTimestampMs: 1124 });
  try {
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Missing synchronized Linux or Node API\+worker memory samples/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
