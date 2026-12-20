import assert from 'node:assert/strict';
import test from 'node:test';
import { formatDate, formatTime, timeBucket } from './public-datetime.js';

test('public-datetime formatDate: stable result across repeated calls (Intl cache)', () => {
  const value = '2026-12-31T18:00:00+03:00';
  const tz = 'Europe/Moscow';
  const r1 = formatDate(value, tz);
  const r2 = formatDate(value, tz);
  const r3 = formatDate(value, tz);
  assert.equal(r1, r2);
  assert.equal(r2, r3);
  assert.ok(r1.length > 0, 'formatted date should be non-empty');
});

test('public-datetime formatTime: different time zones produce different local times', () => {
  const value = '2026-12-31T18:00:00+03:00';
  const msk = formatTime(value, 'Europe/Moscow');
  const ekb = formatTime(value, 'Asia/Yekaterinburg');
  assert.notEqual(msk, ekb, 'different TZ should produce different formatted dates');
});

test('public-datetime formatDate: midnight crossing produces different dates', () => {
  const before = formatDate('2026-12-31T23:59:00+03:00', 'Europe/Moscow');
  const after = formatDate('2027-01-01T00:01:00+03:00', 'Europe/Moscow');
  assert.notEqual(before, after, 'dates across midnight should differ');
});

test('public-datetime formatTime: stable result across repeated calls (Intl cache)', () => {
  const value = '2026-12-31T18:00:00+03:00';
  const tz = 'Europe/Moscow';
  const r1 = formatTime(value, tz);
  const r2 = formatTime(value, tz);
  assert.equal(r1, r2);
  assert.ok(/^\d{2}:\d{2}$/.test(r1), 'time should be HH:MM format');
});

test('public-datetime compares the local day, not the time-zone name', () => {
  const sameDay = '2026-12-31T18:00:00+03:00';
  const crossesMidnight = '2026-12-31T23:30:00+03:00';
  assert.equal(formatDate(sameDay, 'Europe/Moscow'), formatDate(sameDay, 'Asia/Yekaterinburg'));
  assert.notEqual(formatDate(crossesMidnight, 'Europe/Moscow'), formatDate(crossesMidnight, 'Asia/Yekaterinburg'));
});

test('public-datetime classifies all four city-local time buckets', () => {
  for (const [hour, bucket] of [['02', 'night'], ['08', 'morning'], ['13', 'day'], ['19', 'evening']]) {
    const value = `2026-12-31T${hour}:00:00+03:00`;
    assert.equal(timeBucket(value, 'Europe/Moscow'), bucket);
    assert.equal(timeBucket(value, 'Europe/Moscow'), bucket);
  }
});
