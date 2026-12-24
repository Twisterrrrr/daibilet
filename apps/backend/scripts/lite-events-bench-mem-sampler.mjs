#!/usr/bin/env node
/**
 * External memory sampler for the Lite Events P01 bench.
 *
 * QA 2026-12-24: the bench used the in-process `/__audit/metrics` peak, and the
 * arm process was recreated on every repeat — that is not repeated load on one
 * PID. This sampler is a separate OS process that reads `/proc/<pid>/smaps_rollup`
 * every `--interval-ms` (default 30 ms) for one long-lived target process and
 * writes one NDJSON line per attempt. Read failures are recorded as errors and
 * never replaced with zeros.
 *
 * Usage:
 *   node lite-events-bench-mem-sampler.mjs --pid <pid> --interval-ms 30 --out <file.jsonl>
 *
 * Stops on SIGTERM/SIGINT (or when the target disappears) and prints one JSON
 * summary line: sample count, interval stats, error count, absolute peak.
 */
import fs from 'node:fs';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    pid: { type: 'string' },
    'interval-ms': { type: 'string', default: '30' },
    out: { type: 'string' },
    'max-ms': { type: 'string', default: '0' },
  },
});

const targetPid = Number(values.pid || 0);
const intervalMs = Math.max(10, Number(values['interval-ms'] || 30) || 30);
const outFile = values.out ? String(values.out) : '';
const maxMs = Number(values['max-ms'] || 0) || 0;

if (!Number.isFinite(targetPid) || targetPid <= 0) {
  console.error('sampler: --pid is required');
  process.exit(2);
}

const startedAt = Date.now();
const stream = outFile ? fs.createWriteStream(outFile, { flags: 'a' }) : null;

let samples = 0;
let errors = 0;
let firstAt = 0;
let lastAt = 0;
let peakPssKb = null;
let peakRssKb = null;
let peakAt = 0;
let previousAt = 0;
const gapsMs = [];

function writeLine(record) {
  const line = `${JSON.stringify(record)}\n`;
  if (stream) stream.write(line);
}

function readRollup(pid) {
  const text = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
  const pss = /^Pss:\s+(\d+)\s+kB$/m.exec(text);
  const rss = /^Rss:\s+(\d+)\s+kB$/m.exec(text);
  if (!pss || !rss) throw new Error('smaps_rollup: Pss/Rss fields not found');
  return { pssKb: Number(pss[1]), rssKb: Number(rss[1]) };
}

let timer = null;
let stopping = false;

function finish(reason) {
  if (stopping) return;
  stopping = true;
  if (timer) clearTimeout(timer);
  const durationMs = lastAt ? lastAt - firstAt : 0;
  const sortedGaps = [...gapsMs].sort((a, b) => a - b);
  const summary = {
    event: 'sampler-summary',
    targetPid,
    samplerPid: process.pid,
    intervalMs,
    wallMs: Date.now() - startedAt,
    samples,
    errors,
    measuredMs: durationMs,
    intervals: sortedGaps.length
      ? {
          min: sortedGaps[0],
          median: sortedGaps[Math.floor(sortedGaps.length / 2)],
          p95: sortedGaps[Math.min(sortedGaps.length - 1, Math.ceil(0.95 * sortedGaps.length) - 1)],
          max: sortedGaps[sortedGaps.length - 1],
        }
      : null,
    peakPssKb,
    peakRssKb,
    peakAtMs: peakAt ? peakAt - firstAt : null,
    reason,
  };
  if (stream) {
    stream.end(() => {
      console.log(JSON.stringify(summary));
      process.exit(0);
    });
  } else {
    console.log(JSON.stringify(summary));
    process.exit(0);
  }
}

function tick() {
  const now = Date.now();
  try {
    const { pssKb, rssKb } = readRollup(targetPid);
    samples += 1;
    if (!firstAt) firstAt = now;
    if (previousAt) gapsMs.push(now - previousAt);
    previousAt = now;
    lastAt = now;
    if (peakPssKb == null || pssKb > peakPssKb) {
      peakPssKb = pssKb;
      peakAt = now;
    }
    if (peakRssKb == null || rssKb > peakRssKb) peakRssKb = rssKb;
    writeLine({ t: now - startedAt, pssKb, rssKb });
  } catch (error) {
    errors += 1;
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'read-error';
    writeLine({ t: now - startedAt, error: code });
  }
  if (maxMs > 0 && now - startedAt >= maxMs) {
    finish('max-ms');
    return;
  }
  timer = setTimeout(tick, intervalMs);
}

process.on('SIGTERM', () => finish('sigterm'));
process.on('SIGINT', () => finish('sigint'));
tick();
