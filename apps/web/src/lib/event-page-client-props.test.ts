import assert from 'node:assert/strict';
import test from 'node:test';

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
