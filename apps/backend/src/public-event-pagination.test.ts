import assert from 'node:assert/strict';
import test from 'node:test';

import {
  normalizePublicEventPagination,
  paginatePublicEventSessions,
  parsePublicEventPagination,
} from './public-event-pagination.js';

const sessions = Array.from({ length: 100 }, (_, index) => ({ id: `session-${index + 1}` }));

test('public event schedule pages include sessions after the old 64 row boundary', () => {
  const page = paginatePublicEventSessions(sessions, { sessionsOffset: 64, sessionsLimit: 32 });
  assert.equal(page.sessions[0]?.id, 'session-65');
  assert.equal(page.sessions[31]?.id, 'session-96');
  assert.equal(page.sessionsOffset, 64);
  assert.equal(page.sessionsNextOffset, 96);
  assert.equal(page.sessionsHasMore, true);
});

test('public event schedule page reports the final page and an exhausted offset', () => {
  const page = paginatePublicEventSessions(sessions, { sessionsOffset: 96, sessionsLimit: 32 });
  assert.deepEqual(page.sessions.map((session) => session.id), ['session-97', 'session-98', 'session-99', 'session-100']);
  assert.equal(page.sessionsNextOffset, 100);
  assert.equal(page.sessionsHasMore, false);

  const exhausted = paginatePublicEventSessions(sessions, { sessionsOffset: 100, sessionsLimit: 32 });
  assert.deepEqual(exhausted.sessions, []);
  assert.equal(exhausted.sessionsNextOffset, 100);
  assert.equal(exhausted.sessionsHasMore, false);
});

test('pagination parsing clamps page size and rejects unsafe offsets', () => {
  assert.deepEqual(parsePublicEventPagination(new URLSearchParams('sessionsOffset=64&sessionsLimit=200')), {
    sessionsOffset: 64,
    sessionsLimit: 32,
  });
  assert.deepEqual(parsePublicEventPagination(new URLSearchParams('sessionsOffset=9007199254740992&sessionsLimit=0')), {
    sessionsOffset: 0,
    sessionsLimit: 32,
  });
  assert.deepEqual(normalizePublicEventPagination(), { sessionsOffset: 0, sessionsLimit: 32 });
});
