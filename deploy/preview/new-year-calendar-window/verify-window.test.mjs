import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isNewYearScheduleDay, resolveNewYearScheduleWindow } from '../../../packages/contracts/src/catalog.ts';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {
      const js = fileURLToPath(new URL(specifier, context.parentURL));
      const ts = js.slice(0, -3) + '.ts';
      if (!fs.existsSync(js) && fs.existsSync(ts)) return next(pathToFileURL(ts).href, context);
    }
    return next(specifier, context);
  },
});
const { findCatalogGroupsWithDateRangeSlots, matchesCatalogDayRange } =
  await import('../../../apps/backend/src/public-catalog-date-filter.ts');

test('only explicit valid New Year calendar windows are eligible', () => {
  assert.deepEqual(resolveNewYearScheduleWindow({ date: '2026-12-24' }), { from:'2026-12-24', to:'2026-12-24' });
  assert.deepEqual(resolveNewYearScheduleWindow({ dateFrom: '2026-12-24' }), { from:'2026-12-24', to:'2027-01-14' });
  assert.deepEqual(resolveNewYearScheduleWindow({ dateTo: '2026-12-24' }), { from:'2026-12-01', to:'2026-12-24' });
  for (const date of ['2026-12-32','2026-11-30','2027-01-15','today','weekend','holidays','all']) {
    assert.equal(isNewYearScheduleDay(date),false,date);
    assert.equal(resolveNewYearScheduleWindow({date}),null,date);
  }
  assert.equal(resolveNewYearScheduleWindow({dateFrom:'2027-01-08',dateTo:'2026-12-25'}),null);
});

test('exact date range projection uses event-local day and only positive provider membership', async () => {
  const before='2026-12-23T13:59:00Z', easternMidnight='2026-12-23T14:00:00Z';
  const beforeMoscow='2026-12-23T20:59:00Z', moscowMidnight='2026-12-23T21:00:00Z';
  assert.equal(matchesCatalogDayRange(beforeMoscow,'2026-12-24','2026-12-24','Europe/Moscow'),false);
  assert.equal(matchesCatalogDayRange(moscowMidnight,'2026-12-24','2026-12-24','Europe/Moscow'),true);
  assert.equal(matchesCatalogDayRange(before,'2026-12-24','2026-12-24','Asia/Vladivostok'),false);
  assert.equal(matchesCatalogDayRange(easternMidnight,'2026-12-24','2026-12-24','Asia/Vladivostok'),true);
  const allowed={id:'group-primary-foreign',groupEventIds:['foreign','same-source'],eligibleEventIds:['same-source'],timeZone:'Europe/Moscow'};
  const noProvider={id:'unverified-primary',groupEventIds:['unverified-member'],eligibleEventIds:[],timeZone:'Europe/Moscow'};
  const result=await findCatalogGroupsWithDateRangeSlots([allowed,noProvider],{from:'2026-12-24',to:'2026-12-24'},async(ids)=>{
    assert.deepEqual(ids,['same-source']);
    return [{id:'member-fifth',eventId:'same-source',startsAt:moscowMidnight},{id:'foreign-date',eventId:'foreign',startsAt:moscowMidnight}];
  });
  assert.deepEqual(result.get(allowed.id)?.map(x=>x.id),['member-fifth']);
  assert.equal(result.has(noProvider.id),false);
});

test('old date matcher still loads primary and group members without the opt-in scope', async () => {
  const group={id:'primary',groupEventIds:['member'],timeZone:'Europe/Moscow'};
  await findCatalogGroupsWithDateRangeSlots([group],{from:'2026-12-24'},async(ids)=>{
    assert.deepEqual(ids,['member','primary']); return [];
  });
});

test('opt-in cached calendar labels, local dates and time buckets equal existing Intl semantics', async () => {
  const { matchesCachedLandingScheduleDay, cachedLandingScheduleTimeBucket } =
    await import('../../../apps/backend/src/landing-preview-clock.ts');
  const { timeBucket } = await import('../../../apps/backend/src/public-datetime.ts');
  for (const zone of ['Europe/Moscow','Europe/Kaliningrad','Asia/Vladivostok','Asia/Yakutsk','UTC','America/New_York']) {
    for (const start of ['2026-12-23T13:59:00Z','2026-12-23T14:00:00Z','2026-12-23T20:59:00Z','2026-12-23T21:00:00Z',
      '2026-12-24T08:20:44Z','2026-12-24T12:10:00Z','2026-12-24T16:05:23Z','invalid']) {
      assert.equal(matchesCachedLandingScheduleDay(start,'2026-12-24','2026-12-24',zone),matchesCatalogDayRange(start,'2026-12-24','2026-12-24',zone));
      assert.equal(cachedLandingScheduleTimeBucket(start,zone),timeBucket(start,zone));
    }
  }
});
