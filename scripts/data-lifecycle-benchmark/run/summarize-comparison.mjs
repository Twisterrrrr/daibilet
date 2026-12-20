#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || '.');
const schedule = JSON.parse(fs.readFileSync(path.join(root, 'sequence.json'), 'utf8'));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
const runs = schedule.runs.map((entry) => {
  const dir = path.join(root, 'runs', entry.runId);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'run-manifest.json'), 'utf8'));
  const summary = JSON.parse(fs.readFileSync(path.join(dir, 'run-summary.json'), 'utf8'));
  const driver = readJsonl(path.join(dir, 'driver.jsonl'));
  if (manifest.runId !== entry.runId || manifest.variant !== entry.variant || manifest.block !== entry.block) {
    throw new Error(`Run manifest mismatch in ${entry.runId}`);
  }
  return { ...entry, manifest, summary, driver };
});
if (runs.length !== schedule.blocks * 4) throw new Error('Sequence does not contain exactly four runs per block.');

const metrics = [
  ['API + worker RSS peak', (r) => r.summary.peaksMiB.apiPlusWorkerAligned.rss, 'MiB'],
  ['API + worker PSS peak', (r) => r.summary.peaksMiB.apiPlusWorkerAligned.pss, 'MiB'],
  ['API container cgroup memory peak', (r) => r.summary.peaksMiB.apiContainerCgroupMemory.peakReportedMax, 'MiB'],
  ['Worker RSS peak', (r) => r.summary.peaksMiB.worker.rss, 'MiB'],
  ['Worker PSS peak', (r) => r.summary.peaksMiB.worker.pss, 'MiB'],
  ['Worker heapUsed peak', (r) => r.summary.peaksMiB.worker.heapUsed, 'MiB'],
];
const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const fmt = (value) => value === null ? 'n/a' : value.toFixed(1);
const lines = [
  '# DAIBILET API + DTO worker comparison',
  '',
  `Schedule: ${schedule.blockOrders.join(', ')} (${runs.length} runs; ${schedule.blocks} blocks).`,
  `Generated: ${new Date().toISOString()}.`,
  '',
  '| Metric | Baseline median | Optimized median | Change | Unit |',
  '|---|---:|---:|---:|---|',
];
for (const [label, select, unit] of metrics) {
  const baseline = median(runs.filter((r) => r.variant === 'baseline').map(select));
  const optimized = median(runs.filter((r) => r.variant === 'optimized').map(select));
  const change = baseline && optimized !== null ? `${((optimized / baseline - 1) * 100).toFixed(1)}%` : 'n/a';
  lines.push(`| ${label} | ${fmt(baseline)} | ${fmt(optimized)} | ${change} | ${unit} |`);
}
lines.push('', '## Worker stage memory profile', '', 'Sampled RSS and heapUsed peaks within completed worker stages; raw stage memory observations are retained in each run summary.', '', '| Stage | Baseline RSS peak | Optimized RSS peak | Baseline heapUsed peak | Optimized heapUsed peak | Unit |', '|---|---:|---:|---:|---:|---|');
const stageNames = [...new Set(runs.flatMap((run) => (run.summary.stageMemory || []).map((row) => row.stage).filter(Boolean)))].sort();
for (const stage of stageNames) {
  const peaks = ['baseline', 'optimized'].map((variant) => {
    const rows = runs.filter((run) => run.variant === variant).flatMap((run) => (run.summary.stageMemory || []).filter((row) => row.stage === stage));
    return { rss: Math.max(0, ...rows.map((row) => Number(row.rssBytes || 0))) / 1048576, heap: Math.max(0, ...rows.map((row) => Number(row.heapUsedBytes || 0))) / 1048576 };
  });
  lines.push(`| ${stage} | ${fmt(peaks[0].rss)} | ${fmt(peaks[1].rss)} | ${fmt(peaks[0].heap)} | ${fmt(peaks[1].heap)} | MiB |`);
}
lines.push('', '## Per-block paired profile', '', '| Block | Order | Baseline cgroup peak median | Optimized cgroup peak median | Change |', '|---:|---|---:|---:|---:|');
for (let block = 1; block <= schedule.blocks; block++) {
  const group = runs.filter((r) => r.block === block);
  if (group.length !== 4 || new Set(group.map((r) => r.variant)).size !== 2) throw new Error(`Unbalanced ABBA/BAAB block ${block}`);
  const base = median(group.filter((r) => r.variant === 'baseline').map((r) => r.summary.peaksMiB.apiContainerCgroupMemory.peakReportedMax));
  const opt = median(group.filter((r) => r.variant === 'optimized').map((r) => r.summary.peaksMiB.apiContainerCgroupMemory.peakReportedMax));
  lines.push(`| ${block} | ${group[0].order} | ${fmt(base)} | ${fmt(opt)} | ${base && opt !== null ? `${((opt / base - 1) * 100).toFixed(1)}%` : 'n/a'} |`);
}
lines.push('', '## Request and revision profile', '', 'Values are medians across runs for the HTTP p95 and serial rebuild completion time.', '', '| Measure | Baseline | Optimized | Unit |', '|---|---:|---:|---|');
const routeKeys = [...new Set(runs.flatMap((run) => run.driver.filter((row) => row.event === 'profile_complete').flatMap((row) => row.results.map((result) => result.route))))];
for (const route of routeKeys) {
  const values = ['baseline', 'optimized'].map((variant) => median(runs.filter((run) => run.variant === variant).flatMap((run) => run.driver.filter((row) => row.event === 'profile_complete').flatMap((row) => row.results.filter((result) => result.route === route).map((result) => result.p95Ms)))));
  lines.push(`| ${route} p95 | ${fmt(values[0])} | ${fmt(values[1])} | ms |`);
}
for (const kind of ['no-op', 'single-entity']) {
  const values = ['baseline', 'optimized'].map((variant) => median(runs.filter((run) => run.variant === variant).flatMap((run) => run.driver.filter((row) => row.event === 'entity_revision' && (row.isNoop ? 'no-op' : 'single-entity') === kind).map((row) => row.elapsedMs))));
  lines.push(`| ${kind} revision end-to-end | ${fmt(values[0])} | ${fmt(values[1])} | ms |`);
}
lines.push('', '## Interpretation', '', 'A lower memory peak is a reduction; a negative percentage indicates lower optimized usage. Use per-block results and raw time series when deciding whether the change is repeatable. This report does not establish production OOM causality.', '');
fs.writeFileSync(path.join(root, 'benchmark-report.md'), lines.join('\n'));
console.log(path.join(root, 'benchmark-report.md'));
