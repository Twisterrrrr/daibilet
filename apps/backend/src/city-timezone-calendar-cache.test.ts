import assert from 'node:assert/strict';
import test from 'node:test';
import { diffLocalDays, getLocalDateParts, isLocalWeekend, resolveCityTimeZone } from './city-timezone.js';

test('calendar filters use event-local today, tomorrow and weekend across midnight', () => {
  const fridayUtc = '2026-12-25T20:59:59Z';
  const saturdayMsk = '2026-12-25T21:00:00Z';
  for (const city of ['Москва', 'Санкт-Петербург']) {
    const tz = resolveCityTimeZone(city);
    assert.deepEqual(getLocalDateParts(saturdayMsk, tz), { year: 2026, month: 12, day: 26 });
    assert.equal(diffLocalDays(saturdayMsk, new Date(fridayUtc), tz), 1);
    assert.equal(diffLocalDays(saturdayMsk, new Date(saturdayMsk), tz), 0);
    assert.equal(isLocalWeekend(fridayUtc, tz), false);
    assert.equal(isLocalWeekend(saturdayMsk, tz), true);
  }
  assert.equal(diffLocalDays(saturdayMsk, new Date(fridayUtc), 'UTC'), 0);
  assert.equal(isLocalWeekend(saturdayMsk, 'UTC'), false);
  assert.equal(isLocalWeekend(fridayUtc, 'Asia/Yekaterinburg'), true);
});

test('date parts stay correct across summer and winter local midnight', () => {
  for (const [timeZone, before, after] of [
    ['America/New_York', '2026-03-08T04:59:59Z', '2026-03-08T05:00:00Z'],
    ['America/New_York', '2026-11-01T03:59:59Z', '2026-11-01T04:00:00Z'],
    ['Europe/Berlin', '2026-03-28T22:59:59Z', '2026-03-28T23:00:00Z'],
    ['Europe/Berlin', '2026-10-24T21:59:59Z', '2026-10-24T22:00:00Z'],
  ] as const) {
    assert.equal(diffLocalDays(after, new Date(before), timeZone), 1);
    assert.equal(isLocalWeekend(after, timeZone), true);
  }
  assert.equal(getLocalDateParts('invalid', 'UTC'), null);
  assert.equal(isLocalWeekend('invalid', 'UTC'), false);
  assert.throws(() => getLocalDateParts('2026-12-21T00:00:00Z', 'Invalid/Zone'), RangeError);
});

test('repeated date and weekday checks reuse one formatter per kind', () => {
  const Stock = Intl.DateTimeFormat;
  let made = 0;
  class Counted extends Stock {
    constructor(...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      super(...args);
      made += 1;
    }
  }
  Object.defineProperty(Intl, 'DateTimeFormat', { value: Counted, writable: true, configurable: true });
  try {
    for (let i = 0; i < 5; i++) {
      assert.equal(diffLocalDays('2026-12-26T00:01:00Z', new Date('2026-12-25T23:59:00Z'), 'Antarctica/Troll'), 1);
      assert.equal(isLocalWeekend('2026-12-26T00:01:00Z', 'Antarctica/Troll'), true);
    }
    assert.equal(made, 2);
  } finally {
    Object.defineProperty(Intl, 'DateTimeFormat', { value: Stock, writable: true, configurable: true });
  }
});
