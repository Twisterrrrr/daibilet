import assert from 'node:assert/strict';
import test from 'node:test';
import { editorialSourceHash } from './editorial-text.js';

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
