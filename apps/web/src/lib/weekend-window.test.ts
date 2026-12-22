import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveWeekendWindows, shiftIsoDay } from './weekend-window.ts';

/**
 * «На выходных» windows (audit 2026-12-22, D4): the catalog `date=weekend`
 * preset matched any future Saturday/Sunday, so the page showed April events on
 * 22 December. Windows are computed per city calendar instead.
 */

test('weekday reference: Tuesday points at the coming Saturday and Sunday', () => {
  const windows = resolveWeekendWindows(new Date('2026-12-22T10:00:00+03:00'), 'Europe/Moscow');
  assert.equal(windows.today, '2026-12-22');
  assert.deepEqual(
    { start: windows.current.startDay, end: windows.current.endDay },
    { start: '2026-12-26', end: '2026-12-27' },
  );
  assert.equal(windows.current.label, '26-27 декабря');
  assert.equal(windows.current.titleLabel, '26-27 декабря');
  assert.deepEqual(
    { start: windows.next.startDay, end: windows.next.endDay },
    { start: '2027-01-02', end: '2027-01-03' },
  );
  assert.equal(windows.next.label, '2-3 января');
  assert.equal(windows.next.titleLabel, '2-3 января 2027');
});

test('Saturday keeps the current weekend as today plus tomorrow', () => {
  const windows = resolveWeekendWindows(new Date('2026-12-26T12:00:00+03:00'), 'Europe/Moscow');
  assert.equal(windows.current.startDay, '2026-12-26');
  assert.equal(windows.current.endDay, '2026-12-27');
  assert.equal(windows.next.startDay, '2027-01-02');
});

test('Sunday shows only the remaining day of the current weekend', () => {
  const windows = resolveWeekendWindows(new Date('2026-12-27T12:00:00+03:00'), 'Europe/Moscow');
  assert.equal(windows.current.startDay, '2026-12-27');
  assert.equal(windows.current.endDay, '2026-12-27');
  assert.equal(windows.current.label, '27 декабря');
  assert.equal(windows.next.startDay, '2027-01-02');
});

test('Monday rolls the current weekend to the next Saturday', () => {
  const windows = resolveWeekendWindows(new Date('2026-12-28T12:00:00+03:00'), 'Europe/Moscow');
  assert.equal(windows.current.startDay, '2027-01-02');
  assert.equal(windows.current.titleLabel, '2-3 января 2027');
  assert.equal(windows.next.startDay, '2027-01-09');
  assert.equal(windows.next.endDay, '2027-01-10');
});

test('December 31 and January 1 resolve to the first weekend of the new year', () => {
  for (const iso of ['2026-12-31T12:00:00+03:00', '2027-01-01T12:00:00+03:00']) {
    const windows = resolveWeekendWindows(new Date(iso), 'Europe/Moscow');
    assert.equal(windows.current.startDay, '2027-01-02', iso);
    assert.equal(windows.current.endDay, '2027-01-03', iso);
    assert.equal(windows.next.startDay, '2027-01-09', iso);
  }
});

test('leap day does not break the calendar arithmetic', () => {
  const windows = resolveWeekendWindows(new Date('2028-02-29T12:00:00+03:00'), 'Europe/Moscow');
  assert.equal(windows.today, '2028-02-29');
  assert.equal(windows.current.startDay, '2028-03-04');
  assert.equal(windows.current.endDay, '2028-03-05');
  assert.equal(windows.next.startDay, '2028-03-11');
});

test('the same instant belongs to different weekends in different time zones', () => {
  const instant = new Date('2026-12-27T14:00:00Z');
  const moscow = resolveWeekendWindows(instant, 'Europe/Moscow');
  const vladivostok = resolveWeekendWindows(instant, 'Asia/Vladivostok');
  assert.equal(moscow.today, '2026-12-27');
  assert.equal(moscow.current.startDay, '2026-12-27');
  assert.equal(vladivostok.today, '2026-12-28');
  assert.equal(vladivostok.current.startDay, '2027-01-02');
});

test('local midnight crossing is decided in the city zone, not UTC', () => {
  const instant = new Date('2026-12-26T22:30:00Z');
  const kaliningrad = resolveWeekendWindows(instant, 'Europe/Kaliningrad');
  assert.equal(kaliningrad.today, '2026-12-27');
  assert.equal(kaliningrad.current.startDay, '2026-12-27');
  assert.equal(kaliningrad.current.endDay, '2026-12-27');
});

test('day shifting keeps month, year and leap boundaries', () => {
  assert.equal(shiftIsoDay('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftIsoDay('2027-01-01', -1), '2026-12-31');
  assert.equal(shiftIsoDay('2028-02-28', 1), '2028-02-29');
  assert.equal(shiftIsoDay('2028-03-01', -1), '2028-02-29');
});
