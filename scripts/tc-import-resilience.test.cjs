const test = require('node:test');
const assert = require('node:assert/strict');
const { validateCatalogEvent, processCatalogEventRows } = require('./tc-import-catalog.js');

function event(externalId, overrides = {}) {
  return { externalId, title: `Event ${externalId}`, description: 'Source text', status: 'PUBLIC', eventType: 'recurring', tags: [], ticketSets: [], venue: {}, category: {}, ...overrides };
}

function fakeClient() {
  const calls = [];
  return { calls, async query(sql) { calls.push(sql); return { rows: [] }; } };
}

test('validates normalized records before any row writes', () => {
  assert.deepEqual(validateCatalogEvent(event('x')), []);
  assert.ok(validateCatalogEvent(event('bad', { ticketSets: {} })).includes('ticketSets must be an array'));
});

test('isolates invalid row and keeps processing later valid rows', async () => {
  const client = fakeClient();
  const written = [];
  const result = await processCatalogEventRows(client, [event('1'), event('bad', { title: '' }), event('2')], {
    persistEvent: async (item) => { written.push(item.externalId); return { eventId: `evt_${item.externalId}`, sessions: 1, offers: 1, tags: 0, venue: false, city: false, hasWidgetUrl: true }; },
    persistMetadata: async () => {},
  });
  assert.deepEqual(written, ['1', '2']);
  assert.equal(result.importedEvents, 2);
  assert.equal(result.rejectedEvents.length, 1);
  assert.deepEqual(result.importedExternalIds, ['1', '2']);
  assert.equal(client.calls.filter((sql) => sql === 'SAVEPOINT tc_event_import').length, 2);
});

test('rolls back only row savepoint for application-level failure', async () => {
  const client = fakeClient();
  const result = await processCatalogEventRows(client, [event('bad'), event('ok')], {
    persistEvent: async (item) => {
      if (item.externalId === 'bad') throw new Error('malformed source payload');
      return { eventId: 'evt_ok', sessions: 0, offers: 0, tags: 0, venue: false, city: false, hasWidgetUrl: false };
    },
    persistMetadata: async () => {},
  });
  assert.equal(result.importedEvents, 1);
  assert.equal(result.rejectedEvents[0].stage, 'normalization_or_write');
  assert.ok(client.calls.includes('ROLLBACK TO SAVEPOINT tc_event_import'));
});

test('does not suppress PostgreSQL data or integrity failures', async () => {
  const client = fakeClient();
  const dbError = Object.assign(new Error('constraint violation'), { code: '23503' });
  await assert.rejects(() => processCatalogEventRows(client, [event('bad')], {
    persistEvent: async () => { throw dbError; }, persistMetadata: async () => {},
  }), (error) => error === dbError);
});
