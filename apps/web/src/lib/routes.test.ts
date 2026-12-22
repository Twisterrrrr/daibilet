import assert from 'node:assert/strict';
import test from 'node:test';
import { eventHref, eventSitemapSlug } from './routes.ts';

test('catalog event links prefer the stable EventPage slug', () => {
  assert.equal(
    eventHref({
      id: 'evt-123',
      slug: 'legacy-slot-6a12345678901234567890ab',
      eventPagePublishedSlug: 'regular-show-moscow',
      title: 'Регулярное шоу',
    }),
    '/events/regular-show-moscow',
  );
});

test('catalog event links keep the legacy slug as a fallback without EventPage mapping', () => {
  assert.equal(
    eventHref({ id: 'evt-123', slug: 'legacy-slot', title: 'Регулярное шоу' }),
    '/events/legacy-slot',
  );
});

test('old snapshots and draft associations do not take over public links', () => {
  const event = { id: 'evt-123', slug: 'working-source', title: 'Show', eventPageSlug: 'draft' };
  assert.equal(eventHref(event), '/events/working-source');
  assert.equal(eventSitemapSlug(event), 'working-source');
  assert.equal(eventSitemapSlug({ ...event, eventPagePublishedSlug: 'noindex-page' }), null);
  assert.equal(eventSitemapSlug({ ...event, eventPageIndexableSlug: 'index-page' }), 'index-page');
});

test('sitemap excludes a pending physical fallback without changing access or a stable page', () => {
  const event = { id: 'pending-event', slug: 'physical-tc', title: 'Show' };
  const pending = { ...event, seoImportPending: true } as const;
  assert.equal(eventHref(pending), '/events/physical-tc');
  assert.equal(eventSitemapSlug(pending), null);
  assert.equal(eventSitemapSlug(event), 'physical-tc');
  assert.equal(eventSitemapSlug({ ...pending, eventPageIndexableSlug: 'stable' }), 'stable');
});
