import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BoundedIntlDateTimeFormatCache,
  DTO_INTL_FORMATTER_CACHE_MAX,
} from './intl-date-time-format-cache.js';

function countingCache(maxEntries: number) {
  let created = 0;
  const cache = new BoundedIntlDateTimeFormatCache(maxEntries, (locale, options) => {
    created += 1;
    return new Intl.DateTimeFormat(locale, options);
  });
  return { cache, creations: () => created };
}

test('reuses the same formatter and canonicalizes option property order', () => {
  const { cache, creations } = countingCache(4);
  const first = cache.get('en-GB', { hour: 'numeric', timeZone: 'Europe/Moscow' });
  const second = cache.get('en-GB', { timeZone: 'Europe/Moscow', hour: 'numeric' });

  assert.strictEqual(first, second);
  assert.equal(creations(), 1);
});

test('keeps the cache bounded and evicts the least recently used formatter', () => {
  const { cache, creations } = countingCache(2);
  const optionsA = { weekday: 'short', timeZone: 'UTC' } as const;
  const optionsB = { weekday: 'short', timeZone: 'Europe/Moscow' } as const;
  const optionsC = { weekday: 'short', timeZone: 'Asia/Vladivostok' } as const;

  const formatterA = cache.get('en-US', optionsA);
  cache.get('en-US', optionsB);
  assert.strictEqual(cache.get('en-US', optionsA), formatterA); // A becomes most recently used.
  cache.get('en-US', optionsC); // Evicts B.
  assert.strictEqual(cache.get('en-US', optionsA), formatterA);
  const recreatedB = cache.get('en-US', optionsB);

  assert.notStrictEqual(recreatedB, formatterA);
  assert.equal(creations(), 4);
  assert.equal(cache.size, 2);
  assert.equal(cache.maxEntries, 2);
  assert.equal(DTO_INTL_FORMATTER_CACHE_MAX, 64);
});

test('locale, options, and time zone all participate in the key without collisions', () => {
  const { cache, creations } = countingCache(8);
  const utcHour = cache.get('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'UTC' });
  const moscowHour = cache.get('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Europe/Moscow' });
  const britishHour = cache.get('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'UTC' });
  const alternateHourOption = cache.get('en-US', { hour: 'numeric', hour12: false, timeZone: 'UTC' });

  assert.notStrictEqual(utcHour, moscowHour);
  assert.notStrictEqual(utcHour, britishHour);
  assert.notStrictEqual(utcHour, alternateHourOption);
  assert.equal(creations(), 4);
  assert.equal(cache.size, 4);
});

test('preserves local time and date across a Moscow midnight boundary', () => {
  const cache = new BoundedIntlDateTimeFormatCache();
  const localDate = cache.get('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Moscow',
  });
  const localHour = cache.get('en-GB', {
    hour: 'numeric', hourCycle: 'h23', timeZone: 'Europe/Moscow',
  });
  const beforeMidnight = new Date('2026-12-31T20:59:00.000Z');
  const afterMidnight = new Date('2026-12-31T21:01:00.000Z');

  assert.equal(localDate.format(beforeMidnight), '2026-12-31');
  assert.equal(localDate.format(afterMidnight), '2027-01-01');
  assert.equal(localHour.format(beforeMidnight), '23');
  assert.equal(localHour.format(afterMidnight), '00');
  assert.equal(beforeMidnight.toISOString(), '2026-12-31T20:59:00.000Z');
  assert.equal(afterMidnight.toISOString(), '2026-12-31T21:01:00.000Z');
});

test('preserves local weekday classification around a UTC date boundary', () => {
  const cache = new BoundedIntlDateTimeFormatCache();
  const weekday = cache.get('en-US', { weekday: 'short', timeZone: 'Europe/Moscow' });

  assert.equal(weekday.format(new Date('2026-12-04T20:30:00.000Z')), 'Fri');
  assert.equal(weekday.format(new Date('2026-12-04T21:30:00.000Z')), 'Sat');
});
