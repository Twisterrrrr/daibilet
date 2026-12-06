import assert from 'node:assert/strict';
import test from 'node:test';
import { EDITORIAL_SOURCE_HASH_VERSION, editorialPlainText, editorialSourceHash } from './editorial-text.js';

test('editorial source hash ignores formatting and non-content schedule/price fields', () => {
  const first = { title: '  Ночная   экскурсия ', description: '<p>Описание&nbsp; программы</p>', ageLimit: '6+', price: 1000, slots: ['2027-01-01'] };
  const second = { title: 'Ночная экскурсия', description: 'Описание программы', ageLimit: '6+', price: 1500, slots: ['2027-02-01'] };
  assert.equal(editorialSourceHash(first), editorialSourceHash(second));
});

test('editorial source hash changes for meaningful title, description, and age changes', () => {
  const source = { title: 'Ночная экскурсия', description: 'Описание программы', ageLimit: '6+' };
  assert.notEqual(editorialSourceHash(source), editorialSourceHash({ ...source, title: 'Дневная экскурсия' }));
  assert.notEqual(editorialSourceHash(source), editorialSourceHash({ ...source, description: 'Новое описание программы' }));
  assert.notEqual(editorialSourceHash(source), editorialSourceHash({ ...source, ageLimit: '12+' }));
});

test('string hash remains compatible with historical description-only batches', () => {
  assert.equal(editorialSourceHash('<p>Описание&nbsp; программы</p>'), editorialSourceHash('Описание программы'));
});

test('hash contract versions distinguish the historical description hash from canonical fields', () => {
  const source = { title: 'Экскурсия', description: '<p>Описание</p>', ageLimit: '6+' };
  assert.equal(EDITORIAL_SOURCE_HASH_VERSION, 2);
  assert.equal(editorialSourceHash(source, 1), editorialSourceHash(source.description));
  assert.notEqual(editorialSourceHash(source, 1), editorialSourceHash(source));
});

test('plain text normalization is stable across CRLF, LF, and equivalent HTML formatting', () => {
  const plain = 'Заголовок\nОписание программы';
  assert.equal(editorialPlainText('Заголовок\r\nОписание программы'), plain);
  assert.equal(editorialPlainText('<h2>Заголовок</h2><p>Описание программы</p>'), plain);
  assert.equal(editorialSourceHash(plain), editorialSourceHash('<h2>Заголовок</h2><p>Описание программы</p>'));
  assert.equal(editorialSourceHash(plain), editorialSourceHash(plain));
});

test('invalid numeric HTML entities become replacement characters without throwing', () => {
  assert.equal(editorialPlainText('A&#0;B'), 'A\ufffdB');
  assert.equal(editorialPlainText('A&#xD800;B'), 'A\ufffdB');
  assert.equal(editorialPlainText('A&#x110000;B'), 'A\ufffdB');
  assert.equal(editorialPlainText('A&#x1F600;B'), 'A😀B');
  assert.doesNotThrow(() => editorialSourceHash('A&#999999999999999999999;B'));
});
