import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EventHero, EventBuyCard } from '@/components/EventPage.client';

import type { PublicEventPageDto } from '@daibilet/contracts/public';

import { toEventPageClientPayload, toEventPageExtrasDocument } from './event-page-client-props.ts';

function fixture(): PublicEventPageDto {
  const event = { id: 'event-1', slug: 'event-1', title: 'Event' } as PublicEventPageDto['event'];
  const content = {
    summary: 'Editorial summary',
    sections: [{ id: 'about', kind: 'about', body: 'Editorial body' }],
    gallery: [{ url: '/images/one.webp', alt: 'First', caption: 'Caption', credit: 'Author' }],
    facts: [{ label: 'Duration', value: 'Two hours', sourceUrl: 'https://example.test/source' }],
    sources: [{ title: 'Sources', url: 'https://example.test/source' }],
    // Historic production content includes server-only keys outside the public contract.
    sourceArchive: { raw: 'x'.repeat(2_800_000) },
    activeEditorialText: { intro: 'Unconsumed alternative' },
  };
  return {
    generatedAt: '2026-12-20T00:00:00Z',
    event,
    eventPage: {
      slug: 'published-event',
      title: 'Published event',
      seoH1: 'Editorial heading',
      heroImageUrl: '/images/hero.webp',
      summary: 'Editorial summary',
      content,
    },
    requestedSessionContext: { startsAt: '2026-12-20T12:00:00Z', dateLabel: '20 December', cityName: 'Moscow' },
    sessions: [],
    offers: [],
    ticketPrices: [],
    purchaseOptions: [],
    related: [],
    landings: [],
    stats: { sessions: 0 },
  };
}

test('EventPage keeps editorial identity without reading or cloning a multi-megabyte document', () => {
  const original = fixture();
  const fullPage = original.eventPage!;
  const originalContent = fullPage.content;
  const before = JSON.stringify(fullPage);
  assert.ok(Buffer.byteLength(before) > 2_800_000);

  let contentReads = 0;
  Object.defineProperty(fullPage, 'content', {
    enumerable: true,
    get() {
      contentReads++;
      return originalContent;
    },
  });
  const payload = toEventPageClientPayload(original);

  assert.equal(contentReads, 0);
  assert.deepEqual(payload.eventPage, {
    slug: 'published-event',
    title: 'Published event',
    seoH1: 'Editorial heading',
    heroImageUrl: '/images/hero.webp',
  });
  assert.deepEqual(payload.event, original.event);
  assert.deepEqual(payload.requestedSessionContext, original.requestedSessionContext);
  assert.deepEqual(payload.sessions, original.sessions);
  assert.ok(Buffer.byteLength(JSON.stringify(payload)) < 1024);
  assert.equal(JSON.stringify(original.eventPage), before);
});

test('event extras preserve rendered gallery and facts, not hidden sections or source metadata', () => {
  const page = fixture().eventPage!;
  const before = JSON.stringify(page.content);
  const extras = toEventPageExtrasDocument(page.content);

  assert.deepEqual(extras, {
    variant: 'event',
    content: {
      gallery: [{ url: '/images/one.webp', alt: 'First', caption: 'Caption', credit: 'Author' }],
      facts: [{ label: 'Duration', value: 'Two hours' }],
    },
  });
  assert.ok(Buffer.byteLength(JSON.stringify(extras)) < 512);
  assert.equal(JSON.stringify(page.content), before);
  assert.equal(page.content.sections![0].body, 'Editorial body');
});

test('legacy events still use a null editorial identity', () => {
  const payload = toEventPageClientPayload({ ...fixture(), eventPage: undefined });
  assert.equal(payload.eventPage, null);
});

test('plain API JSON is projected without cloning the nested purchase data', () => {
  const original = JSON.parse(JSON.stringify(fixture())) as PublicEventPageDto;
  const payload = toEventPageClientPayload(original);
  assert.strictEqual(payload.event, original.event);
  assert.strictEqual(payload.sessions, original.sessions);
  assert.strictEqual(payload.offers, original.offers);
  assert.strictEqual(payload.purchaseOptions, original.purchaseOptions);
  assert.strictEqual(payload.requestedSessionContext, original.requestedSessionContext);
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), payload);
});

(globalThis as typeof globalThis & { React: typeof React }).React = React;

test('EventPage hero and purchase card SSR HTML are unchanged by removing the JSON clone', () => {
  const raw = fixture();
  raw.event = {
    id: 'evt_0123456789abcdef01234567', slug: 'fixture-page', title: 'Fixture event',
    category: 'Concert', tags: [], city: 'Москва', citySlug: 'moskva',
    venue: 'Fixture venue', venueKind: 'concert_hall', venueAddress: 'Тестовая, 1',
    eventType: 'CONCERT', landingSlugs: [], priceFrom: 1000,
    purchaseProvider: 'TICKETSCLOUD', widgetProvider: 'TICKETSCLOUD',
    externalId: '0123456789abcdef01234567', purchaseUrl: 'https://ticketscloud.com/v1/widgets/common?token=fixture&event=0123456789abcdef01234567',
  };
  raw.sessions = Array.from({ length: 32 }, (_, i) => ({
    id: 'slot-' + i, eventId: raw.event.id,
    startsAt: '2099-01-' + String(1 + (i % 28)).padStart(2, '0') + 'T12:00:00Z',
    dateLabel: 'January', timeLabel: '15:00', priceFrom: 1000,
    purchaseProvider: 'TICKETSCLOUD', purchaseUrl: raw.event.purchaseUrl,
    purchaseReady: true,
  })) as PublicEventPageDto['sessions'];
  raw.stats = { sessions: 32, priceFrom: 1000 };
  const original = JSON.parse(JSON.stringify(raw)) as PublicEventPageDto;
  // The previous projection's wire shape (before this commit).
  const old = JSON.parse(JSON.stringify({
    generatedAt: original.generatedAt,
    event: original.event,
    eventPage: {
      slug: original.eventPage!.slug, title: original.eventPage!.title,
      seoH1: original.eventPage!.seoH1, heroImageUrl: original.eventPage!.heroImageUrl,
    },
    requestedSessionContext: original.requestedSessionContext ?? null,
    sessions: original.sessions, offers: original.offers ?? [],
    ticketPrices: original.ticketPrices ?? [], purchaseOptions: original.purchaseOptions ?? [],
    related: original.related ?? [], peerEvents: original.peerEvents ?? [],
    landings: original.landings ?? [], stats: original.stats,
  })) as ReturnType<typeof toEventPageClientPayload>;
  const next = toEventPageClientPayload(original);
  assert.deepEqual(next, old);
  const render = (payload: typeof next) => renderToStaticMarkup(React.createElement(React.Fragment, null,
    React.createElement(EventHero, { payload, aggregate: null, peers: [] }),
    React.createElement(EventBuyCard, { payload }),
  ));
  const before = render(old);
  assert.equal(render(next), before);
  assert.match(before, /<h1/);
  assert.match(before, /data-tc-event="0123456789abcdef01234567"/);
});

test('EventPage projection preserves schedule paging and stable route only when present', () => {
  const raw = fixture();
  raw.event = {
    id: 'evt_0123456789abcdef01234567', slug: 'physical-alias', title: 'Fixture event',
    category: 'Concert', tags: [], city: 'Москва', citySlug: 'moskva',
    venue: 'Fixture venue', venueKind: 'concert_hall', eventType: 'CONCERT', landingSlugs: [],
    purchaseProvider: 'TICKETSCLOUD', widgetProvider: 'TICKETSCLOUD',
    externalId: '0123456789abcdef01234567', purchaseUrl: 'https://ticketscloud.com/v1/widgets/common?token=fixture&event=0123456789abcdef01234567',
  };
  raw.eventPageRoute = { slug: 'stable-page', published: true, isIndexable: true, status: 'PUBLISHED' };
  raw.sessionsOffset = 0;
  raw.sessionsNextOffset = 32;
  raw.sessionsHasMore = true;
  raw.stats = { sessions: 64, priceFrom: 1000 };
  const result = toEventPageClientPayload(raw);
  assert.strictEqual(result.eventPageRoute, raw.eventPageRoute);
  assert.equal(result.sessionsOffset, 0);
  assert.equal(result.sessionsNextOffset, 32);
  assert.equal(result.sessionsHasMore, true);
  const html = renderToStaticMarkup(React.createElement(EventBuyCard, { payload: result }));
  assert.match(html, /Показать все даты/);
  const missing = toEventPageClientPayload(fixture());
  assert.equal('sessionsHasMore' in missing, false);
  assert.equal('eventPageRoute' in missing, false);
  const terminal = toEventPageClientPayload({ ...raw, sessionsHasMore: false, sessionsNextOffset: 64 });
  const endHtml = renderToStaticMarkup(React.createElement(EventBuyCard, { payload: terminal }));
  assert.doesNotMatch(endHtml, /Показать все даты/);
  assert.equal(terminal.sessionsHasMore, false);
  assert.equal(terminal.sessionsNextOffset, 64);
});
