/**
 * D01 measurement primitives.
 *
 * No dependencies: plain Node 22. Linux-specific values (PSS, /proc) degrade to
 * null off Linux so the harness still runs on the developer machine.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

export function round(value, digits = 2) {
  if (value == null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function bytes(value) {
  if (value == null || !Number.isFinite(value)) return null;
  return Math.round(value);
}

/**
 * RSS from the OS plus PSS when the kernel exposes smaps_rollup (Linux).
 * PSS is the only fair number for a multi-process Node deployment; RSS double
 * counts shared pages.
 */
export function processMemory() {
  const usage = process.memoryUsage();
  const out = {
    rss: bytes(usage.rss),
    heapTotal: bytes(usage.heapTotal),
    heapUsed: bytes(usage.heapUsed),
    external: bytes(usage.external),
    arrayBuffers: bytes(usage.arrayBuffers),
    pss: null,
    anon: null,
  };
  try {
    const rollup = fs.readFileSync('/proc/self/smaps_rollup', 'utf8');
    for (const line of rollup.split('\n')) {
      const pss = line.match(/^Pss:\s+(\d+)\s+kB/);
      if (pss) out.pss = Number(pss[1]) * 1024;
      const anon = line.match(/^Anonymous:\s+(\d+)\s+kB/);
      if (anon) out.anon = Number(anon[1]) * 1024;
    }
  } catch {
    // not Linux, or smaps_rollup not readable: keep nulls
  }
  return out;
}

/** Force a GC when the process was started with --expose-gc. Returns true if it ran. */
export function forceGc() {
  if (typeof globalThis.gc !== 'function') return false;
  globalThis.gc();
  globalThis.gc();
  return true;
}

/** Retained-heap style probe: measure heapUsed right after a forced GC. */
export function gcHeapUsed() {
  const gcRan = forceGc();
  const mem = processMemory();
  return { gcRan, heapUsed: mem.heapUsed, rss: mem.rss, pss: mem.pss, external: mem.external };
}

export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/** Cold read + JSON.parse cost of a snapshot file, with byte and object sizes. */
export async function loadSnapshotMeasured(filePath) {
  const before = processMemory();
  const t0 = performance.now();
  const st = await fsp.stat(filePath);
  const raw = await fsp.readFile(filePath, 'utf8');
  const readMs = performance.now() - t0;
  const t1 = performance.now();
  const parsed = JSON.parse(raw);
  const parseMs = performance.now() - t1;
  const after = processMemory();
  const digest = sha256(Buffer.from(raw, 'utf8'));
  return {
    filePath,
    fileBytes: st.size,
    contentBytes: Buffer.byteLength(raw, 'utf8'),
    mtimeMs: st.mtimeMs,
    sha256: digest,
    readMs: round(readMs),
    parseMs: round(parseMs),
    loadMs: round(readMs + parseMs),
    sessions: Array.isArray(parsed?.sessions) ? parsed.sessions.length : null,
    memoryBefore: before,
    memoryAfter: after,
    snapshot: parsed,
  };
}

/**
 * Event-loop lag sampler: a 1 ms timer records how late it actually fires.
 * Unlike monitorEventLoopDelay this also sees a single long synchronous block
 * (a full-catalog facet pass, a JSON.parse of the snapshot) as one big gap.
 */
export function startEventLoopLagMonitor(resolutionMs = 1) {
  const startedAt = performance.now();
  let last = startedAt;
  const gaps = [];
  const timer = setInterval(() => {
    const now = performance.now();
    gaps.push(now - last - resolutionMs);
    last = now;
  }, resolutionMs);
  timer.unref?.();
  return {
    stop() {
      clearInterval(timer);
      const finishedAt = performance.now();
      // A synchronous block stops the timer from firing at all, so the closing
      // gap is the longest one and must be counted.
      gaps.push(finishedAt - last - resolutionMs);
      const elapsedMs = finishedAt - startedAt;
      const positive = gaps.filter((gap) => gap > 0);
      return {
        elapsedMs: round(elapsedMs),
        samples: gaps.length,
        p50Ms: percentile(positive.length ? positive : gaps, 50),
        p95Ms: percentile(positive.length ? positive : gaps, 95),
        maxMs: gaps.length ? round(Math.max(...gaps), 3) : null,
        totalBlockedMs: round(gaps.reduce((acc, gap) => acc + Math.max(0, gap), 0)),
      };
    },
  };
}

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return round(sorted[index], 3);
}

export function summarize(samples) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    n: sorted.length,
    minMs: round(sorted[0], 3),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: round(sorted[sorted.length - 1], 3),
    meanMs: round(sum / sorted.length, 3),
  };
}

/** Median / p95 / max helper for integer counters (bytes, slot counts). */
export function distribution(values) {
  const numbers = values.filter((value) => Number.isFinite(value));
  if (!numbers.length) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
  return {
    n: sorted.length,
    p50: at(50),
    p90: at(90),
    p95: at(95),
    p99: at(99),
    max: sorted[sorted.length - 1],
    min: sorted[0],
    sum: sorted.reduce((acc, value) => acc + value, 0),
  };
}

export function nowIso() {
  return new Date().toISOString();
}

export function writeJson(targetPath, payload) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return targetPath;
}
