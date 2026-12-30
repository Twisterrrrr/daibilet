import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

// Load the real React server dispatcher, not the client-export cache no-op.
test('public directory memo shares settled success per render but not pending or failed reads', () => {
  const webRoot = path.resolve(__dirname, '../..');
  const result = spawnSync(process.execPath, ['--conditions=react-server', '--import', 'tsx', '-e', `
    const assert = require('node:assert/strict');
    const React = require('react');
    const { renderToReadableStream } = require('next/dist/compiled/react-server-dom-webpack/server.node');
    const { memoizeSuccessfulPublicRead } = require('./src/server/public-read-request-memo.ts');

    async function render(probe) {
      const errors = [];
      async function App() {
        await probe();
        return React.createElement('h1', null, 'directory');
      }
      const stream = await renderToReadableStream(React.createElement(App), {}, {
        onError(error) { errors.push(error); }
      });
      for await (const chunk of stream) { /* consume complete Flight response */ }
      assert.deepEqual(errors, []);
    }

    (async () => {
      // Successful settled data is reused inside, but never across renders.
      let reads = 0;
      const success = memoizeSuccessfulPublicRead(async () => ({ revision: ++reads }));
      const results = [];
      async function checkSuccess() {
        const first = await success();
        assert.strictEqual(await success(), first);
        assert.strictEqual(await success(), first);
        results.push(first);
      }
      await render(checkSuccess);
      await Promise.all([render(checkSuccess), render(checkSuccess)]);
      assert.equal(reads, 3);
      assert.equal(new Set(results).size, 3);

      // Both unfinished reads must execute; one rejection cannot poison its peer.
      await render(async () => {
        const pending = [];
        const load = memoizeSuccessfulPublicRead(() => new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
        }));
        const failure = new Error('temporary');
        const first = load();
        const second = load();
        assert.equal(pending.length, 2);
        const rejected = assert.rejects(first, (error) => error === failure);
        const value = { destinations: ['moskva'] };
        pending[0].reject(failure);
        pending[1].resolve(value);
        await rejected;
        assert.strictEqual(await second, value);
        assert.strictEqual(await load(), value);
        assert.equal(pending.length, 2);
      });

      // One-shot rejection followed by a sequential caller must retry normally.
      await render(async () => {
        const failure = new Error('temporary');
        const value = { destinations: ['spb'] };
        let attempts = 0;
        const load = memoizeSuccessfulPublicRead(async () => {
          if (++attempts === 1) throw failure;
          return value;
        });
        await assert.rejects(load(), (error) => error === failure);
        assert.strictEqual(await load(), value);
        assert.strictEqual(await load(), value);
        assert.equal(attempts, 2);
      });

      // A nullable response is not treated as an accepted directory.
      for (const missing of [null, undefined]) {
        await render(async () => {
          let attempts = 0;
          const value = { destinations: ['region'] };
          const load = memoizeSuccessfulPublicRead(async () => ++attempts === 1 ? missing : value);
          assert.strictEqual(await load(), missing);
          assert.strictEqual(await load(), value);
          assert.strictEqual(await load(), value);
          assert.equal(attempts, 2);
        });
      }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `], { cwd: webRoot, encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
});
