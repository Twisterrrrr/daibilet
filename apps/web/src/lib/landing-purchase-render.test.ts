import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { LandingDatedScheduleContext, LandingPurchaseButton } from '@/components/landing/LandingPurchaseButton.client';
import type { PublicSessionDto } from '@daibilet/contracts/public';

(globalThis as typeof globalThis & { React: typeof React }).React = React;

function renderPurchaseButton(session: Record<string, unknown>, dated = false) {
  return renderToStaticMarkup(
    React.createElement(LandingDatedScheduleContext.Provider, { value: dated },
      React.createElement(LandingPurchaseButton, {
        session: session as unknown as PublicSessionDto,
        label: 'Купить билет',
      }),
    ),
  );
}

test('dated slot from a sibling Event links to the PDP instead of buying for representative', () => {
  const html = renderPurchaseButton({
    id: 'evt_0123456789abcdef01234567',
    eventPageSlug: 'river-cruise',
    eventPagePublishedSlug: 'river-cruise',
    purchaseProvider: 'TICKETSCLOUD',
    purchaseUrl: 'https://ticketscloud.com/v1/widgets/common?token=jwt&event=0123456789abcdef01234567',
    upcomingSlots: [{ eventId: 'different-source-event', startsAt: '2027-01-06T11:00:00Z' }],
  }, true);
  assert.match(html, /href="\/events\/river-cruise"/);
  assert.doesNotMatch(html, /data-tc-event|ticketscloud\.com/);
});

test('dated sibling slot never links to an unconfirmed EventPage slug', () => {
  const html = renderPurchaseButton({
    id: 'evt_0123456789abcdef01234567',
    eventPageSlug: 'draft-river-cruise',
    purchaseProvider: 'TICKETSCLOUD',
    purchaseUrl: 'https://ticketscloud.com/v1/widgets/common?token=jwt&event=0123456789abcdef01234567',
    upcomingSlots: [{ eventId: 'different-source-event', startsAt: '2027-01-06T11:00:00Z' }],
  }, true);
  assert.match(html, /href="\/events\/event-evt-0123456789abcdef01234567"/);
  assert.doesNotMatch(html, /draft-river-cruise|data-tc-event|ticketscloud\.com/);
});

test('collection TC CTA uses Ticketscloud and never emits a Daibilet checkout link', () => {
  const html = renderPurchaseButton({
    id: 'evt_0123456789abcdef01234567',
    purchaseProvider: 'TICKETSCLOUD',
    purchaseUrl: 'https://ticketscloud.com/v1/widgets/common?token=jwt&event=0123456789abcdef01234567',
  });

  assert.match(html, /Купить билет/);
  assert.match(html, /data-tc-event="0123456789abcdef01234567"/);
  assert.match(html, /data-tc-token="jwt"/);
  assert.doesNotMatch(html, /daibilet\.ru|\/checkout/i);
});

test('collection TEP CTA does not expose an internal checkout URL', () => {
  const html = renderPurchaseButton({
    id: 'evt_tep_12345',
    purchaseProvider: 'TEPLOHOD',
    purchaseUrl: 'https://daibilet.ru/checkout/order/12345',
  });

  assert.match(html, /Купить билет/);
  assert.doesNotMatch(html, /daibilet\.ru|\/checkout/i);
});

test('unknown collection provider with a Daibilet checkout URL fails closed', () => {
  const html = renderPurchaseButton({
    id: 'event-123',
    purchaseUrl: 'https://pay.daibilet.ru/checkout/order/123',
  });

  assert.match(html, /disabled/);
  assert.doesNotMatch(html, /href=/i);
});
