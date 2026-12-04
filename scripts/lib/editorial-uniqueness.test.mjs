import test from 'node:test';
import assert from 'node:assert/strict';
import { measureEditorialUniqueness, shingleSimilarity } from './editorial-uniqueness.mjs';

test('identical and substantially overlapping copy is detected by normalized four-grams', () => {
  const source = 'В Петербурге пройдет экскурсия по старинным улицам и известным площадям города';
  assert.equal(shingleSimilarity(source, source), 1);
  assert.equal(measureEditorialUniqueness(source, [source]).score, 0);
});

test('uniqueness reports NOT_CHECKED when no comparison corpus is supplied', () => {
  assert.deepEqual(measureEditorialUniqueness('Короткий текст'), {
    status: 'NOT_CHECKED', score: null, maxSimilarity: null, compared: 0,
  });
});

test('unrelated texts receive a high uniqueness score', () => {
  const result = measureEditorialUniqueness(
    'На сцене выступит камерный ансамбль с программой французской музыки двадцатого века',
    ['Мастер класс по гончарному делу для начинающих пройдет в городской мастерской'],
  );
  assert.equal(result.status, 'CHECKED');
  assert.equal(result.score, 100);
});
