import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExactWidgetUnavailable, listExactWidgetOfferChoices } from './ExactWidgetOfferPreview.client';

test('twin fares keep separate IDs in deterministic order; no cross-event or inactive substitution', () => {
  const sessions = [{
    id: 'session-a', eventId: 'event-a', startsAt: '2099-01-01T10:00:00Z',
    dateLabel: '1 January', timeLabel: '10:00', purchaseProvider: 'TICKETSCLOUD' as const, purchaseReady: true, vacant: 10,
  }];
  const a = { provider: 'TICKETSCLOUD' as const, eventId: 'event-a', offerId: 'a', title: 'Standard', priceRub: 1000, active: true };
  const b = { ...a, offerId: 'b' };
  const c = { ...b, offerId: 'c', active: false };
  const d = { ...b, eventId: 'event-b', offerId: 'd' };
  const result = listExactWidgetOfferChoices(sessions, [d,b,c,a], 'session-a');
  assert.deepEqual(result.map((x) => [x.provider,x.sessionId,x.offerId]), [['TICKETSCLOUD','session-a','a'],['TICKETSCLOUD','session-a','b']]);
  assert.deepEqual(result, listExactWidgetOfferChoices(sessions, [a,c,b,d], 'session-a'));
  assert.deepEqual(listExactWidgetOfferChoices(sessions, [a,b], 'missing'), []);
  assert.deepEqual(listExactWidgetOfferChoices(sessions, [a,{...a,priceRub:1500}], 'session-a'), []);
});
test('the exact purchase action has no provider link or callable opening', () => {
  const html = renderToStaticMarkup(React.createElement(ExactWidgetUnavailable));
  assert.match(html, /<button type="button" disabled/);
  assert.doesNotMatch(html, /href|data-tc-|https:/);
});