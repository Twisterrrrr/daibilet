import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatDate,
  formatTime,
  timeBucket,
} from './public-catalog.mapper.js';

test('formatDate: stable result across repeated calls (Intl cache)', () => {
  const value = '2026-12-31T18:00:00+03:00';
  const tz = 'Europe/Moscow';
  const r1 = formatDate(value, tz);
  const r2 = formatDate(value, tz);
  const r3 = formatDate(value, tz);
  assert.equal(r1, r2);
  assert.equal(r2, r3);
  assert.ok(r1.length > 0, 'formatted date should be non-empty');
});

test('formatDate: different time zones produce different results', () => {
  const value = '2026-12-31T18:00:00+03:00';
  const msk = formatDate(value, 'Europe/Moscow');
  const ekb = formatDate(value, 'Asia/Yekaterinburg');
  assert.notEqual(msk, ekb, 'different TZ should produce different formatted dates');
});

test('formatDate: midnight crossing produces different dates', () => {
  const before = formatDate('2026-12-31T23:59:00+03:00', 'Europe/Moscow');
  const after = formatDate('2027-01-01T00:01:00+03:00', 'Europe/Moscow');
  assert.notEqual(before, after, 'dates across midnight should differ');
});

test('formatTime: stable result across repeated calls (Intl cache)', () => {
  const value = '2026-12-31T18:00:00+03:00';
  const tz = 'Europe/Moscow';
  const r1 = formatTime(value, tz);
  const r2 = formatTime(value, tz);
  assert.equal(r1, r2);
  assert.ok(/^\d{2}:\d{2}$/.test(r1), 'time should be HH:MM format');
});

test('timeBucket: stable classification across repeated calls', () => {
  const value = '2026-12-31T10:00:00+03:00';
  const tz = 'Europe/Moscow';
  assert.equal(timeBucket(value, tz), 'morning');
  assert.equal(timeBucket(value, tz), 'morning');
});

test('timeBucket: different hours produce different buckets', () => {
  const tz = 'Europe/Moscow';
  assert.equal(timeBucket('2026-12-31T08:00:00+03:00', tz), 'morning');
  assert.equal(timeBucket('2026-12-31T13:00:00+03:00', tz), 'day');
  assert.equal(timeBucket('2026-12-31T19:00:00+03:00', tz), 'evening');
  assert.equal(timeBucket('2026-12-31T02:00:00+03:00', tz), 'night');
});
