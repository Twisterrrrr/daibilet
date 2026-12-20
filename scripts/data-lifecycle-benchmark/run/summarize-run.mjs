#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] || '.');
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
const files = fs.readdirSync(dir).filter((name) => /^node-\d+\.jsonl$/.test(name));
const nodeRows = files.flatMap((file) => readJsonl(path.join(dir, file)).filter((row) => row.source === 'node-preload'));
const procRows = readJsonl(path.join(dir, 'linux-processes.jsonl')).filter((row) => row.source === 'linux-proc');
const stageRows = files.flatMap((file) => readJsonl(path.join(dir, file)).filter((row) => row.source === 'worker-stage'));
const stageMemoryRows = files.flatMap((file) => readJsonl(path.join(dir, file)).filter((row) => row.source === 'worker-stage-memory'));
const alignmentToleranceMs = 125;
const nodeRowsByPid = new Map();
for (const row of nodeRows) {
  if (row.role !== 'api' && row.role !== 'worker') continue;
  const rows = nodeRowsByPid.get(row.pid) || [];
  rows.push(row);
  nodeRowsByPid.set(row.pid, rows);
}
for (const rows of nodeRowsByPid.values()) rows.sort((left, right) => left.timestampMs - right.timestampMs);
function nearestNodeSample(pid, timestampMs) {
  const rows = nodeRowsByPid.get(pid) || [];
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (rows[middle].timestampMs < timestampMs) low = middle + 1;
    else high = middle;
  }
  const options = [rows[low - 1], rows[low]].filter(Boolean);
  options.sort((left, right) => Math.abs(left.timestampMs - timestampMs) - Math.abs(right.timestampMs - timestampMs));
  const nearest = options[0];
  if (!nearest || Math.abs(nearest.timestampMs - timestampMs) > alignmentToleranceMs) return null;
  return { ...nearest, nodeSampleDeltaMs: Math.abs(nearest.timestampMs - timestampMs) };
}
const processRows = procRows.filter((row) => row.role === 'api' || row.role === 'worker').map((row) => {
  const node = nearestNodeSample(row.pid, row.timestampMs);
  return node ? { ...row, ...node, timestampMs: row.timestampMs, nodeSampleDeltaMs: node.nodeSampleDeltaMs } : null;
}).filter(Boolean);
const api = processRows.filter((row) => row.role === 'api');
const worker = processRows.filter((row) => row.role === 'worker');
const processTimes = new Map();
for (const row of processRows) {
  const roles = processTimes.get(row.timestampMs) || { api: [], worker: [] };
  roles[row.role].push(row);
  processTimes.set(row.timestampMs, roles);
}
const aligned = [...processTimes.entries()].flatMap(([timestampMs, roles]) => {
  if (!roles.api.length || !roles.worker.length) return [];
  const sumRole = (rows, key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
  return [{
    timestampMs,
    apiRssBytes: sumRole(roles.api, 'rssBytes'),
    workerRssBytes: sumRole(roles.worker, 'rssBytes'),
    apiPssBytes: sumRole(roles.api, 'pssBytes'),
    workerPssBytes: sumRole(roles.worker, 'pssBytes'),
    cgroupMemoryCurrentBytes: Number(roles.api[0].cgroupMemoryCurrentBytes),
    cgroupMemoryPeakBytes: Number(roles.api[0].cgroupMemoryPeakBytes),
  }];
}).sort((left, right) => left.timestampMs - right.timestampMs).map((row) => ({
  ...row,
  pairRssBytes: row.apiRssBytes + row.workerRssBytes,
  pairPssBytes: row.apiPssBytes + row.workerPssBytes,
}));
const max = (rows, key) => rows.length ? Math.max(...rows.map((row) => Number(row[key] || 0))) : null;
const sum = (rows, key) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);
const stageCompletions = stageRows.filter((row) => row.event === 'public_catalog_rebuild_stage' || row.event === 'public_catalog_snapshot_write_stage' || row.stageEvent === 'snapshot_read' || row.stageEvent === 'snapshot_parse');
const driverRows = fs.existsSync(path.join(dir, 'driver.jsonl')) ? readJsonl(path.join(dir, 'driver.jsonl')) : [];
const acceptedRevisions = driverRows.filter((row) => row.event === 'entity_revision' && row.ok === true);
const expectedUpdates = Number(process.env.DL_BENCH_EXPECTED_UPDATES || 30);
const requiredStages = ['sql_catalog_rows', 'sql_pinned_event_ids', 'collect_city_hubs', 'map_catalog_rows', 'group_dedupe_filter', 'ratings', 'eventpage_slugs', 'serialize_indexes', 'adopt_memory_cache', 'write_disk_snapshot', 'load_previous_snapshot', 'serialize_snapshot_json', 'write_temporary_file', 'atomic_rename'];
const completedStageNames = new Set(stageRows.filter((row) => row.event === 'public_catalog_rebuild_stage' || row.event === 'public_catalog_snapshot_write_stage').map((row) => row.stage));
const missingStages = requiredStages.filter((stage) => !completedStageNames.has(stage));
const workerProcesses = [...new Set(nodeRows.filter((row) => row.role === 'worker').map((row) => row.pid))];
const summary = {
  generatedAt: new Date().toISOString(),
  rawDirectory: dir,
  sourceSamples: { nodeProcesses: nodeRows.length, synchronizedProcessSamples: processRows.length, procSamples: procRows.length, exactlySynchronizedApiWorkerSamples: aligned.length, stageEvents: stageRows.length },
  synchronization: { processSampleIntervalMs: 250, maximumNodeToProcDeltaMs: alignmentToleranceMs, pairSeriesUsesExactProcTimestamp: true },
  peaksMiB: {
    api: { rss: max(api, 'rssBytes') / 1048576, pss: max(api, 'pssBytes') / 1048576, heapUsed: max(api, 'heapUsedBytes') / 1048576, external: max(api, 'externalBytes') / 1048576, arrayBuffers: max(api, 'arrayBuffersBytes') / 1048576, cpuUserSeconds: sum(api, 'cpuUserDeltaUs') / 1e6, cpuSystemSeconds: sum(api, 'cpuSystemDeltaUs') / 1e6 },
    worker: { rss: max(worker, 'rssBytes') / 1048576, pss: max(worker, 'pssBytes') / 1048576, heapUsed: max(worker, 'heapUsedBytes') / 1048576, external: max(worker, 'externalBytes') / 1048576, arrayBuffers: max(worker, 'arrayBuffersBytes') / 1048576, cpuUserSeconds: sum(worker, 'cpuUserDeltaUs') / 1e6, cpuSystemSeconds: sum(worker, 'cpuSystemDeltaUs') / 1e6 },
    apiPlusWorkerAligned: { rss: max(aligned, 'pairRssBytes') / 1048576, pss: max(aligned, 'pairPssBytes') / 1048576 },
    apiContainerCgroupMemory: { currentMax: max(procRows, 'cgroupMemoryCurrentBytes') / 1048576, peakReportedMax: max(procRows, 'cgroupMemoryPeakBytes') / 1048576 },
  },
  stages: stageCompletions,
  stageMemory: stageMemoryRows,
  alignedSeries: aligned,
  revisionSummary: { expected: expectedUpdates, accepted: acceptedRevisions.length },
  stageValidation: { required: requiredStages, missing: missingStages },
};
if (nodeRows.length === 0 || procRows.length === 0 || processRows.length === 0 || aligned.length === 0) throw new Error('Missing synchronized Linux or Node API+worker memory samples.');
const cgroupScopes = [...new Set(procRows.map((row) => row.cgroupScope).filter(Boolean))];
if (cgroupScopes.length !== 1 || procRows.some((row) => !Number.isFinite(Number(row.cgroupMemoryCurrentBytes)) || Number(row.cgroupMemoryCurrentBytes) <= 0)) {
  throw new Error('Could not identify one readable cgroup v2 scope for the API container.');
}
if (expectedUpdates > 0 && acceptedRevisions.length !== expectedUpdates) throw new Error(`Expected ${expectedUpdates} accepted entity revisions, received ${acceptedRevisions.length}.`);
if (missingStages.length) throw new Error(`Missing worker profiling stages: ${missingStages.join(', ')}.`);
if (workerProcesses.length === 0) throw new Error('No worker process memory samples were collected.');
const workerPids = new Set(workerProcesses);
const workerPssSamples = procRows.filter((row) => workerPids.has(row.pid) && Number(row.pssBytes) > 0);
if (workerPssSamples.length === 0) throw new Error('No Linux PSS samples were collected for worker processes.');
const completedProfiles = driverRows.filter((row) => row.event === 'profile_complete');
if (completedProfiles.length !== 1 || completedProfiles[0].ok !== true) throw new Error('Driver did not complete a clean load profile.');
fs.writeFileSync(path.join(dir, 'run-summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({ sourceSamples: summary.sourceSamples, peaksMiB: summary.peaksMiB }));
