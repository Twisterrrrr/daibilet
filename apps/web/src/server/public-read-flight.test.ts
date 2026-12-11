import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicReadFlight } from './public-read-flight';

test('single-flight coalesces active loads but immediately drops settled value, null and rejection', async () => {
  for (const outcome of ['found', null, new Error('offline')]) {
    const flight = createPublicReadFlight();
    let calls = 0;
    function load() {
      calls += 1;
      if (outcome instanceof Error) return Promise.reject(outcome);
      return Promise.resolve(outcome);
    }
    const a = flight.run('k', load);
    const b = flight.run('k', load);
    assert.equal(a, b);
    await Promise.allSettled([a, b]);
    assert.equal(calls, 1);
    assert.equal(await flight.run('k', async () => 'recovered'), 'recovered');
    assert.notEqual(flight.run('k', load), a);
    await Promise.allSettled([flight.run('k', load)]);
    assert.equal(calls, 2);
  }
});

test('invalidation detaches old work, fences its result and never removes the new flight', async () => {
  const flight = createPublicReadFlight();
  let oldRelease!: (value: string) => void;
  let newRelease!: (value: string) => void;
  const oldWait = new Promise<string>((resolve) => { oldRelease = resolve; });
  const newWait = new Promise<string>((resolve) => { newRelease = resolve; });
  const old = flight.run('k', () => oldWait);
  flight.invalidate();
  const fresh = flight.run('k', () => newWait);
  assert.notEqual(old, fresh);
  oldRelease('stale');
  await Promise.resolve();
  assert.equal(flight.run('k', async () => 'wrong'), fresh);
  newRelease('new');
  assert.deepEqual(await Promise.all([old, fresh]), ['new', 'new']);
});


test('an invalidated rejection retries once; repeated invalidation is bounded', async () => {
  const flight = createPublicReadFlight();
  let attempts = 0;
  const load = async () => {
    attempts += 1;
    flight.invalidate();
    throw new Error('obsolete 404');
  };
  await assert.rejects(flight.run('k', load), /invalidated_during_load/);
  assert.equal(attempts, 2);
  assert.equal(await flight.run('k', async () => 'current'), 'current');
});
