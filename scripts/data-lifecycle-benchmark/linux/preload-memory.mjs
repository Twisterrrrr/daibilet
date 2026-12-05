import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const outputDir = process.env.DL_BENCH_RAW_DIR;
const runId = process.env.DL_BENCH_RUN_ID;
const intervalMs = Number(process.env.DL_BENCH_SAMPLE_MS || 250);
if (outputDir && runId) {
  fs.mkdirSync(outputDir, { recursive: true });
  const target = path.join(outputDir, `node-${process.pid}.jsonl`);
  let descriptor = fs.openSync(target, 'a');
  let stage = null;
  let previousCpu = process.cpuUsage();
  const originalLog = console.log.bind(console);
  const append = (row) => {
    try { fs.writeSync(descriptor, `${JSON.stringify(row)}\n`); } catch { /* best effort */ }
  };
  const workerProcess = process.argv.some((arg) => arg.endsWith('rebuild-public-catalog-dto-cache.mjs'));
  const role = workerProcess ? 'worker' : 'api';
  const workerRunId = process.env.DL_BENCH_WORKER_RUN_ID;
  if (role === 'api' && (process.env.DL_BENCH_ENABLE_TEST_HOOKS === '1' || process.env.DL_BENCH_ENABLE_READINESS_HOOK === '1')) {
    const originalEmit = http.Server.prototype.emit;
    http.Server.prototype.emit = function emitWithRevisionHook(event, ...args) {
      const [request, response] = args;
      const requestPath = request?.url?.split('?')[0];
      if (event !== 'request' || !request || !response || !['/__dlbench/revision', '/__dlbench/ready'].includes(requestPath)) {
        return originalEmit.call(this, event, ...args);
      }
      void (async () => {
        const url = new URL(request.url, 'http://localhost');
        if (requestPath === '/__dlbench/ready') {
          try {
            const dtoUrl = pathToFileURL('/repo/apps/backend/src/public-catalog.dto.ts').href;
            const dto = await import(dtoUrl);
            const sessions = await dto.getPublicCatalogSessions(false, { hydrateSlots: false });
            const indexState = dto.getPublicCatalogLegacyIndexState(sessions);
            const body = { ok: Boolean(indexState?.builtAt), pid: process.pid, builtAt: indexState?.builtAt ?? null, snapshotVersion: indexState?.snapshotVersion ?? null, catalogItemCount: sessions.length };
            response.writeHead(body.ok ? 200 : 503, { 'content-type': 'application/json' });
            response.end(JSON.stringify(body));
          } catch (error) {
            response.writeHead(503, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ ok: false, error: String(error) }));
          }
          return;
        }
        const revision = url.searchParams.get('revision') || '';
        const startedAt = Date.now();
        try {
          const dtoUrl = pathToFileURL('/repo/apps/backend/src/public-catalog.dto.ts').href;
          const dto = await import(dtoUrl);
          const previousSessions = await dto.getPublicCatalogSessions(false, { hydrateSlots: false });
          const previousState = dto.getPublicCatalogLegacyIndexState(previousSessions);
          const previousBuiltAt = previousState?.builtAt ?? 0;
          let sessions = previousSessions;
          let indexState = previousState;
          let attempts = 0;
          for (attempts = 1; attempts <= 3; attempts++) {
            sessions = await dto.getPublicCatalogSessions(true, { hydrateSlots: false });
            indexState = dto.getPublicCatalogLegacyIndexState(sessions);
            if (indexState?.builtAt && indexState.builtAt > previousBuiltAt) break;
            append({ source: 'revision-hook-retry', runId, timestampMs: Date.now(), revision, attempt: attempts, previousBuiltAt, observedBuiltAt: indexState?.builtAt ?? null });
            if (attempts < 3) await new Promise((resolve) => setTimeout(resolve, 250));
          }
          const accepted = Boolean(indexState?.builtAt && indexState.builtAt > previousBuiltAt);
          if (accepted) await new Promise((resolve) => setTimeout(resolve, 300));
          const body = {
            ok: accepted, revision, pid: process.pid, attempts, previousBuiltAt,
            builtAt: indexState?.builtAt ?? null,
            snapshotVersion: indexState?.snapshotVersion ?? null,
            catalogItemCount: sessions.length,
            elapsedMs: Date.now() - startedAt,
          };
          append({ source: 'revision-hook', runId, timestampMs: Date.now(), ...body });
          response.writeHead(accepted ? 200 : 503, { 'content-type': 'application/json' });
          response.end(JSON.stringify(body));
        } catch (error) {
          const body = { ok: false, revision, error: String(error), elapsedMs: Date.now() - startedAt };
          append({ source: 'revision-hook', runId, timestampMs: Date.now(), ...body });
          response.writeHead(500, { 'content-type': 'application/json' });
          response.end(JSON.stringify(body));
        }
      })();
      return true;
    };
  }
  const snapshotPath = process.env.DAIBILET_PUBLIC_CATALOG_DISK_CACHE;
  let previousSnapshotRead = null;
  if (workerProcess && snapshotPath) {
    const originalReadFileSync = fs.readFileSync.bind(fs);
    fs.readFileSync = (file, ...args) => {
      const isSnapshot = path.resolve(String(file)) === path.resolve(snapshotPath);
      if (!isSnapshot) return originalReadFileSync(file, ...args);
      const startedAt = process.hrtime.bigint();
      const result = originalReadFileSync(file, ...args);
      const endedAt = process.hrtime.bigint();
      previousSnapshotRead = typeof result === 'string' ? result : result.toString('utf8');
      append({
        source: 'worker-stage', runId, pid: process.pid, role, timestampMs: Date.now(),
        stageEvent: 'snapshot_read', elapsedMs: Number(endedAt - startedAt) / 1e6,
        bytes: Buffer.byteLength(previousSnapshotRead),
      });
      return result;
    };
    const originalParse = JSON.parse;
    JSON.parse = (value, ...args) => {
      if (typeof value !== 'string' || value !== previousSnapshotRead) return originalParse(value, ...args);
      const startedAt = process.hrtime.bigint();
      const result = originalParse(value, ...args);
      const endedAt = process.hrtime.bigint();
      previousSnapshotRead = null;
      append({
        source: 'worker-stage', runId, pid: process.pid, timestampMs: Date.now(),
        stageEvent: 'snapshot_parse', elapsedMs: Number(endedAt - startedAt) / 1e6,
        bytes: Buffer.byteLength(value),
      });
      return result;
    };
  }
  console.log = (...args) => {
    for (const value of args) {
      if (typeof value !== 'string' || value.length > 100_000) continue;
      try {
        const record = JSON.parse(value);
        if (record.event === 'public_catalog_rebuild_stage_started') { stage = record.stage; appendStageMemory(); }
        if (record.event === 'public_catalog_rebuild_stage') { appendStageMemory(); stage = null; }
        if (record.event === 'public_catalog_rebuild_stage_started'
          || record.event === 'public_catalog_rebuild_stage'
          || record.event === 'public_catalog_snapshot_write_stage') {
          append({ source: 'worker-stage', runId, pid: process.pid, role, timestampMs: Date.now(), ...record });
        }
      } catch { /* ordinary application log */ }
    }
    originalLog(...args);
  };
  if (workerProcess) {
    const originalStderrWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk, ...args) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      append({ source: 'worker-stderr', runId, pid: process.pid, role, timestampMs: Date.now(), text: text.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, 'postgresql://<redacted>') });
      return originalStderrWrite(chunk, ...args);
    };
    const originalError = console.error.bind(console);
    console.error = (...args) => {
      const text = args.map((value) => typeof value === 'string' ? value : String(value)).join(' ')
        .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, 'postgresql://<redacted>');
      append({ source: 'worker-stderr', runId, pid: process.pid, role, timestampMs: Date.now(), text });
      originalError(...args);
    };
    process.once('exit', (exitCode) => append({ source: 'process-exit', runId, pid: process.pid, role, timestampMs: Date.now(), exitCode }));
  }
  let lastStageSampleAt = 0;
  const appendStageMemory = () => {
    const memory = process.memoryUsage();
    append({ source: 'worker-stage-memory', runId, pid: process.pid, role, timestampMs: Date.now(), monotonicNs: process.hrtime.bigint().toString(), stage, rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, externalBytes: memory.external, arrayBuffersBytes: memory.arrayBuffers });
    lastStageSampleAt = Date.now();
  };
  const sample = () => {
    const memory = process.memoryUsage();
    if (workerProcess && stage && Date.now() - lastStageSampleAt >= intervalMs) appendStageMemory();
    const cpu = process.cpuUsage(previousCpu);
    previousCpu = process.cpuUsage();
    const row = {
      source: 'node-preload', runId, pid: process.pid, role,
      timestampMs: Date.now(), monotonicNs: process.hrtime.bigint().toString(),
      rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, heapTotalBytes: memory.heapTotal,
      externalBytes: memory.external, arrayBuffersBytes: memory.arrayBuffers,
      cpuUserDeltaUs: cpu.user, cpuSystemDeltaUs: cpu.system, workerStage: stage,
    };
    append(row);
  };
  sample();
  const timer = setInterval(sample, intervalMs);
  timer.unref();
  process.once('exit', () => {
    clearInterval(timer);
    try { fs.closeSync(descriptor); } catch { /* already closed */ }
  });
}
