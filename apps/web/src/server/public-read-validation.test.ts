import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parsePublicCity, parsePublicDestinations, parsePublicVenue, parsePublicVenues,
} from './public-read-validation';

test('legacy empty or incomplete destinations are not authoritative; complete empty is valid', () => {
  for (const payload of [null, { destinations: [] }, { complete: false, destinations: [] }]) {
    assert.throws(() => parsePublicDestinations(payload), /unexpected_empty_payload/);
  }
  assert.deepEqual(parsePublicDestinations({ complete: true, destinations: [] }).destinations, []);
  assert.throws(() => parsePublicDestinations({ destinations: [{ events: -1 }] }), /malformed_payload/);
});

test('list-like fields must match the endpoint contract; valid zero-results are not errors', () => {
  const venue = { id: 'v', name: 'Museum', city: 'Moscow', type: 'museum', events: 0, categories: {} };
  const city = { id: 'c', slug: 'moskva', name: 'Moscow', title: 'Moscow', type: 'city', events: 0, venues: 0, categories: {} };
  for (const [parser, value] of [
    [parsePublicVenue, { venue, sessions: [], relatedVenues: [], stats: { events: 0, categories: 0 } }],
    [parsePublicCity, { city, sessions: [], venues: [], landings: [], stats: { events: 0, categories: 0, venues: 0 } }],
    [parsePublicVenues, { venues: [], total: 0 }],
  ] as const) {
    assert.deepEqual(parser(value), value);
    assert.throws(() => parser(null), /unexpected_empty_payload/);
    assert.throws(() => parser({}), /malformed_payload/);
  }
  assert.throws(() => parsePublicVenues({ venues: [venue, {}], total: 2 }), /malformed_payload/);
});

test('rejects malformed rendered PDP children without rejecting absent optional content', () => {
  const venue = { id: 'v', name: 'Museum', city: 'Moscow', type: 'museum', events: 0, categories: {} };
  const city = { id: 'c', slug: 'moskva', name: 'Moscow', title: 'Moscow', type: 'city', events: 0, venues: 0, categories: {} };
  const detail = { venue, sessions: [], relatedVenues: [], stats: { events: 0, categories: 0 } };
  const hub = { city, sessions: [], venues: [], landings: [], stats: { events: 0, categories: 0, venues: 0 } };
  for (const bad of [{}, { variant: 'museum', content: { sections: [null] } },
    { variant: 'museum', content: { facts: [{ label: 'label', value: 1 }] } },
    { variant: 'museum', content: { sections: [{ id: 'a', kind: 'custom', items: [{ title: 'Title', details: [{}] }] }] } }]) {
    assert.throws(() => parsePublicVenue({ ...detail, pdp: bad }), /malformed_payload/);
  }
  for (const bad of [{}, { version: 1, isIndexable: true, content: { faq: [{ question: 'Missing answer' }] } },
    { version: 1, isIndexable: true, content: { routes: [{ title: 'Walk', stops: [null] }] } }]) {
    assert.throws(() => parsePublicCity({ ...hub, city: { ...city, pdp: bad } }), /malformed_payload/);
  }
  assert.throws(() => parsePublicVenue({ ...detail, stopEvents: [{}] }), /malformed_payload/);
  assert.throws(() => parsePublicVenue({ ...detail, nearbyEvents: [{ id: 'x', slug: '', title: 'Event' }] }), /malformed_payload/);
  assert.doesNotThrow(() => parsePublicCity({ ...hub, city: { ...city, pdp: { version: 1, isIndexable: false, content: {} } } }));
  assert.doesNotThrow(() => parsePublicVenue({
    ...detail, pdp: { variant: 'museum', content: {} },
    stopEvents: [{ id: 'e', slug: 'event', title: 'Event', imageUrl: null }], nearbyEvents: [],
  }));
  assert.doesNotThrow(() => parsePublicVenue({ ...detail, pdp: null }));
});

test('rejects invalid regional collections and accepts optional/null regional data', () => {
  const city = { id: 'r', slug: 'region', name: 'Region', title: 'Region', type: 'region', events: 1, venues: 0, categories: {} };
  const hub = { city, sessions: [], venues: [], landings: [], stats: { events: 1, venues: 0, categories: 0 } };
  for (const bad of [
    { childCities: {} }, { childCities: [null] }, { centerCity: { slug: 'x' } },
    { regionInfo: { faq: {} } }, { regionInfo: { faq: [null] } },
    { regionInfo: { topPlaces: [{ name: 'Museum', desc: 'Text', cityNames: 'City' }] } },
    { regionNearby: { title: 'Nearby', events: [null] } },
  ]) assert.throws(() => parsePublicCity({ ...hub, ...bad }), /malformed_payload/);
  assert.doesNotThrow(() => parsePublicCity({ ...hub, childCities: [], centerCity: null, regionInfo: { topPlaces: null, faq: null }, regionNearby: null }));
  assert.doesNotThrow(() => parsePublicCity({
    ...hub, centerCity: { name: 'City', slug: 'city', eventCount: 1 },
    childCities: [{ name: 'Town', slug: 'town', eventCount: 1 }],
    regionInfo: { faq: [{ q: 'When?', a: 'Today' }], topPlaces: [{ name: 'Museum', desc: 'Text', cityNames: ['Town'] }] },
    regionTier: 'B',
  }));
});

test('validates optional destination identifiers and the complete hub tag shape', () => {
  const base = { name: 'Москва', type: 'city', events: 3, venues: 1, categories: [] };
  const tag = { label: 'Музеи', events: 2, kind: 'category' };
  const parse = (extra: object) => parsePublicDestinations({ destinations: [{ ...base, ...extra }] });
  for (const extra of [
    { id: null }, { slug: 5 }, { slug: ' ' }, { sourceSlug: {} }, { sourceSlug: null },
    { hubTags: null }, { hubTags: {} }, { hubTags: [null] }, { hubTags: [{}] },
    { hubTags: [{ ...tag, slug: {} }] }, { hubTags: [{ ...tag, label: 1 }] },
    { hubTags: [{ ...tag, events: -1 }] }, { hubTags: [{ ...tag, events: 1.5 }] },
    { hubTags: [{ ...tag, kind: 'unknown' }] },
  ]) assert.throws(() => parse(extra), /malformed_payload/);
  assert.doesNotThrow(() => parse({}));
  assert.doesNotThrow(() => parse({ id: 'city-moscow', slug: 'moscow', sourceSlug: 'москва', hubTags: [] }));
  assert.doesNotThrow(() => parse({ hubTags: [tag, { ...tag, slug: null }, { ...tag, kind: 'landing', slug: 'museums' }] }));
});
