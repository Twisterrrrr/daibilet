import assert from 'node:assert/strict';
import test from 'node:test';

import { runSingleFlight } from './single-flight';

test('runSingleFlight shares one pending promise for the same key', async () => {
  let calls = 0;
  let release: (value: string) => void = () => {};
  const gate = new Promise<string>((resolve) => {
    release = resolve;
  });
  const work = () => {
    calls += 1;
    return gate;
  };
  const first = runSingleFlight('preview:new-year', work);
  const second = runSingleFlight('preview:new-year', work);
  assert.equal(calls, 1);
  assert.equal(first, second);
  release('snapshot');
  assert.deepEqual(await Promise.all([first, second]), ['snapshot', 'snapshot']);
});

test('runSingleFlight keeps different keys independent', async () => {
  const calls: string[] = [];
  const run = (key: string) =>
    runSingleFlight(key, async () => {
      calls.push(key);
      return key;
    });
  const [a, b] = await Promise.all([run('landing:new-year'), run('landing:concerts-genre')]);
  assert.equal(a, 'landing:new-year');
  assert.equal(b, 'landing:concerts-genre');
  assert.deepEqual(calls.sort(), ['landing:concerts-genre', 'landing:new-year']);
});

test('runSingleFlight starts fresh after settle and clears rejections', async () => {
  let calls = 0;
  const first = await runSingleFlight('settle', async () => {
    calls += 1;
    return 'one';
  });
  const second = await runSingleFlight('settle', async () => {
    calls += 1;
    return 'two';
  });
  assert.equal(calls, 2);
  assert.equal(first, 'one');
  assert.equal(second, 'two');

  await assert.rejects(
    runSingleFlight('reject', async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  const recovered = await runSingleFlight('reject', async () => 'recovered');
  assert.equal(recovered, 'recovered');
});
