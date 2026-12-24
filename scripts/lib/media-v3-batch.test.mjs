import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  filterBySelection,
  filterResume,
  holdPlaceIds,
  loadPlacesFromInput,
  loadState,
  mergeStateEntry,
  normalizePlace,
  parseCsv,
  parsePlacesInput,
  reviewRowNumbers,
  saveState,
} from './media-v3-batch.mjs';

test('parseCsv handles quotes, commas and CRLF', () => {
  const csv = 'name,city,latitude\r\n"Мост, Золотой",Владивосток,43.11\r\n"Дом ""А""",Уфа,\r\n';
  const rows = parseCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, 'Мост, Золотой');
  assert.equal(rows[0].latitude, '43.11');
  assert.equal(rows[1].name, 'Дом "А"');
});

test('parsePlacesInput supports JSON array, JSONL and CSV', () => {
  assert.equal(parsePlacesInput('[{"name":"A"}]', 'json').length, 1);
  assert.equal(parsePlacesInput('{"places":[{"name":"A"},{"name":"B"}]}', 'json').length, 2);
  assert.equal(parsePlacesInput('{"name":"A"}\n{"name":"B"}\n', 'jsonl').length, 2);
  const csv = parsePlacesInput('name,city\nМост,Владивосток\n', 'csv');
  assert.equal(csv[0].name, 'Мост');
});

test('normalizePlace maps PDP fields and drops rows without a name', () => {
  const place = normalizePlace({
    sourceKey: 'pdp:abc',
    sourceRow: 7,
    name: 'Золотой мост',
    city: 'Владивосток',
    latitude: 43.11,
    longitude: 131.89,
    placeType: 'ARCHITECTURE',
    placeSubtype: 'bridge',
  });
  assert.equal(place.id, 'pdp:abc');
  assert.equal(place.sourceRow, 7);
  assert.equal(place.lat, 43.11);
  assert.equal(place.placeType, 'ARCHITECTURE');
  assert.equal(place.englishName, '');
  assert.equal(normalizePlace({ city: 'Уфа' }), null);
});

test('state save/load and --resume filter skip processed places', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-v3-state-'));
  const file = path.join(dir, 'state.json');
  assert.deepEqual(loadState(file).places, {});
  const state = loadState(file);
  state.places['pdp:a'] = { candidates: [] };
  saveState(file, state);
  const loaded = loadState(file);
  assert.ok(loaded.places['pdp:a']);
  assert.ok(loaded.updated_at);
  const places = [{ id: 'pdp:a' }, { id: 'pdp:b' }];
  assert.deepEqual(filterResume(places, loaded).map((p) => p.id), ['pdp:b']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('selection filters: review rows, hold ids, city, limit', () => {
  const places = [
    { id: 'a', sourceRow: 3, city: 'Уфа' },
    { id: 'b', sourceRow: 5, city: 'Казань' },
    { id: 'c', sourceRow: 9, city: 'Казань' },
  ];
  assert.deepEqual(
    filterBySelection(places, { rows: reviewRowNumbers({ reviewRows: [{ row: 3 }, { row: 9 }] }) }).map((p) => p.id),
    ['a', 'c'],
  );
  assert.deepEqual(
    filterBySelection(places, { holdIds: holdPlaceIds({ places: { c: { candidates: [{ publication_status: 'HOLD' }] } } }) }).map((p) => p.id),
    ['c'],
  );
  assert.deepEqual(filterBySelection(places, { city: 'казань' }).map((p) => p.id), ['b', 'c']);
  assert.deepEqual(filterBySelection(places, { limit: 1 }).map((p) => p.id), ['a']);
});

test('mergeStateEntry keeps operator decisions on re-run (idempotency)', () => {
  const previous = {
    candidates: [
      { id: 'commons:1', original_id: 'commons:1', operator_decision: 'ACCEPTED_MANUALLY' },
      { id: 'commons:2', original_id: 'commons:2' },
    ],
  };
  const next = {
    candidates: [
      { id: 'commons:1', original_id: 'commons:1', publication_status: 'REVIEW' },
      { id: 'commons:3', original_id: 'commons:3', publication_status: 'ACCEPTED' },
    ],
  };
  const merged = mergeStateEntry(previous, next);
  assert.equal(merged.candidates.length, 2, 'new candidates replace the candidate list');
  assert.equal(merged.candidates[0].operator_decision, 'ACCEPTED_MANUALLY');
  assert.equal(merged.candidates[1].operator_decision, undefined);
});

test('loadPlacesFromInput reads JSONL from disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-v3-input-'));
  const file = path.join(dir, 'places.jsonl');
  fs.writeFileSync(file, '{"name":"A","city":"Уфа"}\n{"name":"B","city":"Казань"}\n', 'utf8');
  const rows = loadPlacesFromInput(file);
  assert.equal(rows.length, 2);
  assert.equal(normalizePlace(rows[1]).city, 'Казань');
  fs.rmSync(dir, { recursive: true, force: true });
});
