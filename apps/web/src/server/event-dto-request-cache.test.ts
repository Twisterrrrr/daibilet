import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

// Use the actual Next-bundled RSC renderer + React server conditional export.
// Regular node:test imports React's client export, where cache() is a no-op.
test('normalized EventPage reads deduplicate inside an RSC render and never across renders', () => {
  const webRoot = path.resolve(__dirname, '../..');
  const result = spawnSync(process.execPath, ['--conditions=react-server', '--import', 'tsx', '-e', `
    const assert = require('node:assert/strict');
    const React = require('react');
    const { renderToReadableStream } = require('next/dist/compiled/react-server-dom-webpack/server.node');
    const { cacheEventDtoRead } = require('./src/server/event-dto-request-cache.ts');
    const seen = new Map();
    const unavailable = new Error('transient failure');
    let recovered = false;
    const load = cacheEventDtoRead(async (slug) => {
      seen.set(slug, (seen.get(slug) || 0) + 1);
      if (slug === 'missing') return { kind: 'miss' };
      if (slug === 'failed' && !recovered) return { kind: 'unavailable', error: unavailable };
      return { kind: 'ok', payload: { slug, revision: seen.get(slug) } };
    });
    async function App({ checkFailure }) {
      const [metadata, page, different, missingA, missingB, errorA, errorB] = await Promise.all([
        load(' %D0%B0 '), load('а'), load('other'),
        load('missing'), load('missing'), load('failed'), load('failed')
      ]);
      assert.strictEqual(metadata, page);
      assert.notStrictEqual(metadata, different);
      assert.strictEqual(missingA, missingB);
      assert.equal(missingA.kind, 'miss');
      assert.strictEqual(errorA, errorB);
      assert.equal(errorA.kind, checkFailure ? 'unavailable' : 'ok');
      if (checkFailure) assert.strictEqual(errorA.error, unavailable);
      return React.createElement('h1', null, metadata.payload.slug);
    }
    async function render(checkFailure) {
      const errors = [];
      const stream = await renderToReadableStream(React.createElement(App, { checkFailure }), {}, {
        onError(error) { errors.push(error); }
      });
      for await (const chunk of stream) { /* consume the complete RSC response */ }
      assert.deepEqual(errors, []);
    }
    (async () => {
      await render(true);
      assert.deepEqual([...seen.entries()], [['а', 1], ['other', 1], ['missing', 1], ['failed', 1]]);
      recovered = true;
      await Promise.all([render(false), render(false)]);
      assert.deepEqual([...seen.entries()], [['а', 3], ['other', 3], ['missing', 3], ['failed', 3]]);
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `], { cwd: webRoot, encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
});
