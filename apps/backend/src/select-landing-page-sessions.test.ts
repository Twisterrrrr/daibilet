import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LANDING_PAGE_SESSION_LIMIT,
  parseLandingScheduleDay,
  selectLandingPageSessions,
} from './public-landing-page-sessions.ts';

test('accepts only real schedule calendar days', () => {
  assert.equal(parseLandingScheduleDay('2028-02-29'), '2028-02-29');
  for (const value of [null, '', '2027-02-29', '2027-1-02', '2027-13-01', '2027-01-01T00:00:00Z']) {
    assert.equal(parseLandingScheduleDay(value), null);
  }
});

function session(partial: { city?: string; citySlug?: string; title?: string; id?: string }) {
  return {
    id: partial.id || partial.title || 's',
    title: partial.title || 'Event',
    city: partial.city || 'Не указан',
    citySlug: partial.citySlug || '',
    destination: partial.city || 'Не указан',
    priceFrom: 1000,
  };
}

test('selectLandingPageSessions: city-scope before cap keeps non-top national rows', () => {
  const matched = [
    ...Array.from({ length: LANDING_PAGE_SESSION_LIMIT }, (_, i) =>
      session({ id: `msk-${i}`, title: `MSK ${i}`, city: 'Москва', citySlug: 'moscow' }),
    ),
    session({ id: 'samara-1', title: 'Standup Samara', city: 'Самара', citySlug: 'samara' }),
    session({ id: 'samara-2', title: 'Standup Samara 2', city: 'Самара', citySlug: 'samara' }),
    session({ id: 'samara-3', title: 'Standup Samara 3', city: 'Самара', citySlug: 'samara' }),
    session({ id: 'samara-4', title: 'Standup Samara 4', city: 'Самара', citySlug: 'samara' }),
  ];

  const national = selectLandingPageSessions(matched, '');
  assert.equal(national.matchCount, matched.length);
  assert.equal(national.pageSessions.length, LANDING_PAGE_SESSION_LIMIT);
  assert.equal(
    national.pageSessions.filter((row) => row.citySlug === 'samara').length,
    0,
    'national top-N would hide Samara (old bug)',
  );

  const cityScoped = selectLandingPageSessions(matched, 'samara');
  assert.equal(cityScoped.matchCount, 4);
  assert.equal(cityScoped.pageSessions.length, 4);
  assert.ok(cityScoped.pageSessions.every((row) => row.citySlug === 'samara'));
});

test('selectLandingPageSessions: runs landing rules only for the city and before pagination', () => {
  const rows = [
    ...Array.from({ length: 70 }, (_, i) => session({ id: 'other-' + i, citySlug: 'kazan' })),
    ...Array.from({ length: 60 }, (_, i) => session({ id: 'local-' + i, citySlug: 'moskva' })),
  ];
  const seen: string[] = [];
  const refine = (scoped: typeof rows) => scoped.filter((row) => {
    seen.push(row.id);
    return !row.id.endsWith('-1');
  });
  const city = selectLandingPageSessions(rows, 'moscow', 48, refine);
  assert.equal(seen.length, 60);
  assert.ok(seen.every((id) => id.startsWith('local-')));
  assert.equal(city.matchCount, 59);
  assert.equal(city.pageSessions.length, 48);
  assert.equal(city.pageSessions[1]?.id, 'local-2');
  const all = selectLandingPageSessions(rows, '', 48, (scoped) => scoped.filter((row) => !row.id.endsWith('-1')));
  assert.equal(all.matchCount, 128);
  const unknown = selectLandingPageSessions(rows, 'unlisted-city', 48, (scoped) => {
    assert.equal(scoped.length, 0);
    return scoped;
  });
  assert.equal(unknown.matchCount, 0);
});

test('selectLandingPageSessions: uncapped matchCount when city has more than grid limit', () => {
  const matched = Array.from({ length: 60 }, (_, i) =>
    session({ id: `samara-${i}`, title: `Concert ${i}`, city: 'Самара', citySlug: 'samara' }),
  );
  const cityScoped = selectLandingPageSessions(matched, 'Самара');
  assert.equal(cityScoped.matchCount, 60);
  assert.equal(cityScoped.pageSessions.length, LANDING_PAGE_SESSION_LIMIT);
});
