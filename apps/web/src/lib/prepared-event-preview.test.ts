import { strict as a } from 'node:assert';
import { test } from 'node:test';
import { selectPreparedEventImages } from './prepared-event-preview.ts';

const key = 'a'.repeat(64);
const small = '/images/events/prepared/' + key + '-320.webp';
const large = '/images/events/prepared/' + key + '-640.webp';
const source = 'https://example.test/image.jpg';
const item = { id: 'event-a', source };
const valid = { source, variants: { 320: small, 640: large } };

test('prepared image requires the exact event and source, with two valid sizes', () => {
  a.deepEqual(selectPreparedEventImages({ 'event-a': valid }, [item]), { [source]: { small, large } });
  a.deepEqual(selectPreparedEventImages({ 'event-a': valid }, [{ ...item, id: 'other' }]), {});
  a.deepEqual(selectPreparedEventImages({ 'event-a': valid }, [{ ...item, source: 'https://example.test/new.jpg' }]), {});
});

test('absent, cross-origin or mismatched images fall back to existing card behavior', () => {
  a.deepEqual(selectPreparedEventImages(null, [item]), {});
  a.deepEqual(selectPreparedEventImages({ 'event-a': { ...valid, variants: { 320: 'https://example.test/x.webp', 640: large } } }, [item]), {});
  a.deepEqual(selectPreparedEventImages({ 'event-a': { ...valid, variants: { 320: small, 640: large.replace(key,'b'.repeat(64)) } } }, [item]), {});
});

test('packaged Web artifact may serve exact immutable assets from its static directory', () => {
  const s = '/_next/static/daibilet-event-previews/' + key + '-320.webp';
  const l = '/_next/static/daibilet-event-previews/' + key + '-640.webp';
  a.deepEqual(selectPreparedEventImages({ 'event-a': { ...valid, variants: { 320: s, 640: l } } }, [item]), { [source]: { small: s, large: l } });
});
