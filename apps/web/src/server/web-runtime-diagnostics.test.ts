import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { registerWebRuntimeDiagnostics } from './web-runtime-diagnostics';

const env: NodeJS.ProcessEnv = { NODE_ENV: 'production', NEXT_RUNTIME: 'nodejs' };
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('Web diagnostics has no dev/build/edge registration; real request starts exactly one unref interval', async () => {
  for (const excluded of ([
    { ...env, NODE_ENV: 'development' }, { ...env, NEXT_RUNTIME: 'edge' },
    { ...env, NEXT_PHASE: 'phase-production-build' },
  ] satisfies NodeJS.ProcessEnv[])) assert.equal(registerWebRuntimeDiagnostics({ env: excluded }), undefined);
  const logs: string[] = [];
  const config = { env, intervalMs: 100, log: (line: string) => logs.push(line) };
  const stop = registerWebRuntimeDiagnostics(config);
  assert.ok(stop);
  assert.equal(registerWebRuntimeDiagnostics(config), stop);
  const server = http.createServer((_req, res) => res.end('OK'));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await sleep(130);
    assert.equal(logs.length, 0, 'registration alone is not sampling');
    const address = server.address();
    assert(address && typeof address === 'object');
    const destination = 'http://127.0.0.1:' + address.port + '/private-test?secret=TEST_MARKER';
    await Promise.all(Array.from({ length: 10 }, async () => {
      const response = await fetch(destination);
      assert.equal(await response.text(), 'OK');
    }));
    const first = Date.now();
    while (!logs.length && Date.now() - first < 1500) await sleep(10);
    assert.ok(logs.length > 0);
    const sample = JSON.parse(logs[0].replace('[web-runtime-diagnostics] ', ''));
    assert.equal(sample.pid, process.pid);
    assert.deepEqual(Object.keys(sample).sort(), [
      'arrayBuffers', 'atUtc', 'eventLoopDelay', 'eventLoopUtilization', 'external',
      'heapTotal', 'heapUsed', 'intervalActualMs', 'pid', 'rss',
    ].sort());
    assert(sample.rss > 0 && sample.heapUsed > 0 && sample.heapTotal >= sample.heapUsed);
    assert(sample.eventLoopUtilization >= 0 && sample.eventLoopUtilization <= 1);
    assert.equal(typeof sample.eventLoopDelay.p95_ms, 'number');
    assert.doesNotMatch(logs.join('\n'), /TEST_MARKER|private-test|secret/);
    assert.equal(registerWebRuntimeDiagnostics(config), stop);
    stop();
    const count = logs.length;
    await sleep(250);
    assert.equal(logs.length, count, 'stop clears timer');
  } finally {
    stop();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('the runtime interval alone does not keep Node alive', () => {
  const root = path.resolve(__dirname, '../..');
  const child = spawnSync(process.execPath, ['--import', 'tsx', '-e', `
    const { registerWebRuntimeDiagnostics } = require('./src/server/web-runtime-diagnostics.ts');
    registerWebRuntimeDiagnostics({env:{NODE_ENV:'production',NEXT_RUNTIME:'nodejs'},intervalMs:60000});
    const { channel }=require('node:diagnostics_channel');
    channel('http.server.request.start').publish({});
  `], { cwd: root, encoding: 'utf8', timeout: 5000 });
  assert.equal(child.status, 0, child.error?.message || child.stderr);
});
