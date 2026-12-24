import assert from 'node:assert/strict';
import test from 'node:test';
import { settleAllOrThrow } from './public-event-parallel.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('early reject waits for the slow sibling to settle before rejecting', async () => {
  const fast = deferred<string>();
  const slow = deferred<string>();
  let slowSettled = false;
  slow.promise.then(
    () => { slowSettled = true; },
    () => { slowSettled = true; },
  );

  let rejectedAt = 0;
  const combined = settleAllOrThrow([fast.promise, slow.promise]).then(
    () => 'resolved',
    (reason: unknown) => {
      rejectedAt = Date.now();
      return `rejected:${String(reason)}`;
    },
  );

  const failure = new Error('fast-query-failed');
  setTimeout(() => fast.reject(failure), 5);
  await pause(60);
  assert.equal(rejectedAt, 0, 'must not reject while the sibling is still running');
  assert.equal(slowSettled, false);

  slow.resolve('slow-ok');
  const outcome = await combined;
  assert.equal(outcome, 'rejected:Error: fast-query-failed');
  assert.equal(slowSettled, true, 'sibling must have settled before rejection propagated');
  assert.ok(rejectedAt > 0);
});

test('first rejection in time order is propagated after all children settle', async () => {
  const early = deferred<string>();
  const late = deferred<string>();
  const slow = deferred<string>();
  const combined = settleAllOrThrow([early.promise, late.promise, slow.promise]).then(
    () => 'resolved',
    (reason: unknown) => reason,
  );

  const earlyError = new Error('early');
  const lateError = new Error('late');
  setTimeout(() => early.reject(earlyError), 10);
  setTimeout(() => late.reject(lateError), 25);
  setTimeout(() => slow.resolve('slow-ok'), 80);

  const error = await combined;
  assert.equal(error, earlyError, 'the earliest rejection must win, like Promise.all');
});

test('successful tuple keeps values and order', async () => {
  const a = deferred<number>();
  const b = deferred<string>();
  const combined = settleAllOrThrow([a.promise, b.promise] as const);
  a.resolve(42);
  b.resolve('ok');
  assert.deepEqual(await combined, [42, 'ok']);
  assert.deepEqual(await settleAllOrThrow([Promise.resolve(1), null] as const), [1, null]);
});

test('deadline-style rejection is deferred until the slow sibling finishes', async () => {
  // Mirrors the EventPage loader when one SQL hits the client-side query
  // deadline while its sibling statement is still executing.
  const timedOut = deferred<never>();
  const sibling = deferred<string>();
  let siblingFinished = false;
  sibling.promise.finally(() => { siblingFinished = true; });

  let settled = false;
  const combined = settleAllOrThrow([timedOut.promise, sibling.promise]).then(
    () => { settled = true; },
    () => { settled = true; },
  );

  setTimeout(() => timedOut.reject(Object.assign(new Error('EventPage DB query timeout'), { code: 'EVENTPAGE_QUERY_TIMEOUT' })), 10);
  await pause(80);
  assert.equal(settled, false, 'reject from one branch must wait for the sibling');
  assert.equal(siblingFinished, false);

  sibling.resolve('late-sibling-ok');
  await combined;
  assert.equal(settled, true);
  assert.equal(siblingFinished, true);
});
