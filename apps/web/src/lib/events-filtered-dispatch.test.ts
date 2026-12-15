import assert from 'node:assert/strict';
import test from 'node:test';
import { isInternalEventsPath, shouldRenderFilteredEvents } from './events-filtered-dispatch.ts';

test('national hub and presentation-only query retain ISR', () => {
  for (const qs of ['', 'city=all', 'city=ALL', 'city=%20&view=list', 'utm_source=example&_rsc=x', 'sort=price']) {
    assert.equal(shouldRenderFilteredEvents('GET', new URLSearchParams(qs)), false, qs);
  }
});

test('explicit city or date dispatches both HTML and Flight queries', () => {
  for (const qs of ['city=kazan', 'city=moscow&from=2026-12-19', 'city=sankt-peterburg&_rsc=x', 'city=all&date=today', 'dateFrom=2026-12-19']) {
    assert.equal(shouldRenderFilteredEvents('GET', new URLSearchParams(qs)), true, qs);
    assert.equal(shouldRenderFilteredEvents('HEAD', new URLSearchParams(qs)), true, qs);
    assert.equal(shouldRenderFilteredEvents('POST', new URLSearchParams(qs)), false, qs);
  }
});

test('the internal destination is recognized even with an encoded segment', () => {
  for (const p of ['/internal-events-catalog', '/internal-events-catalog/', '/%69nternal-events-catalog']) {
    assert.equal(isInternalEventsPath(p), true, p);
  }
  assert.equal(isInternalEventsPath('/events'), false);
  assert.equal(isInternalEventsPath('/%zz'), false);
});
