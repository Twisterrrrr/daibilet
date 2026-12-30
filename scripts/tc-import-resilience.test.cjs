const test = require('node:test');
const assert = require('node:assert/strict');
const { validateCatalogEvent, processCatalogEventRows, CatalogRowError } = require('./tc-import-catalog.js');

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
      if (item.externalId === 'bad') throw new CatalogRowError('malformed source payload');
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

test('only explicitly classified catalog row failures are isolated', async () => {
  const client = fakeClient();
  await assert.rejects(() => processCatalogEventRows(client, [event('bad')], {
    persistEvent: async () => { throw new Error('unexpected programming error'); },
  }), /unexpected programming error/);
  assert.ok(client.calls.includes('ROLLBACK TO SAVEPOINT tc_event_import'));
});

test('rolls city cache back together with the database savepoint', async () => {
  const client = fakeClient();
  const cacheValues = [];
  const result = await processCatalogEventRows(client, [event('bad'), event('good')], {
    persistEvent: async (item, cityCache) => {
      if (item.externalId === 'bad') {
        cityCache.set('city-new', 'city-new');
        throw new CatalogRowError('test-only row failure after city creation');
      }
      cacheValues.push(cityCache.has('city-new'));
      cityCache.set('city-new', 'city-new');
      return { eventId: 'event-good', sessions: 0, offers: 0, tags: 0, venue: false, city: true, hasWidgetUrl: true };
    },
  });
  assert.deepEqual(cacheValues, [false]);
  assert.deepEqual(result.importedExternalIds, ['good']);
  assert.equal(result.rejectedEvents.length, 1);
});

test('normalizes external ID once for validation, row writes, metadata and coverage IDs', async () => {
  const written = [];
  const metadata = [];
  const normalized = await processCatalogEventRows(fakeClient(), [event('  tc-42  ')], {
    metadataByExternalId: new Map([['tc-42', { externalId: 'tc-42' }]]),
    persistEvent: async (item) => { written.push(item.externalId); return { eventId: 'event-42', sessions: 0, offers: 0, tags: 0, venue: false, city: false, hasWidgetUrl: true }; },
    persistMetadata: async (item) => metadata.push(item.externalId),
  });
  assert.deepEqual(written, ['tc-42']);
  assert.deepEqual(metadata, ['tc-42']);
  assert.deepEqual(normalized.importedExternalIds, ['tc-42']);
});

test('coverage remains mandatory for successfully imported IDs on a partial run', () => {
  const { assertCatalogCoverage } = require('./tc-import-catalog.js');
  assert.throws(() => assertCatalogCoverage(['good'], 0), /coverage check failed/u);
  assert.doesNotThrow(() => assertCatalogCoverage(['good'], 1));
});

test('partial full snapshots never run missing-row deactivation', () => {
  const { shouldReconcileMissingCatalogRows } = require('./tc-import-catalog.js');
  assert.equal(shouldReconcileMissingCatalogRows({ partial: true, skipMissingFromCatalog: false }), false);
  assert.equal(shouldReconcileMissingCatalogRows({ partial: false, skipMissingFromCatalog: false }), true);
  assert.equal(shouldReconcileMissingCatalogRows({ partial: false, skipMissingFromCatalog: true }), false);
});

test('snapshot and provider metadata identity checks use the same trimmed external ID', () => {
  const { assertCatalogSnapshot, assertProviderMetadataSnapshot } = require('./tc-import-catalog.js');
  const catalog = [event(' tc-1 ')];
  assert.doesNotThrow(() => assertCatalogSnapshot(catalog, { counts: { events: 1 } }));
  assert.doesNotThrow(() => assertProviderMetadataSnapshot(catalog, [{ externalId: 'tc-1' }], 'same', 'same'));
  assert.throws(() => assertCatalogSnapshot([event('tc-1'), event(' tc-1 ')], null), /identity check failed/u);
});

test('partial sync run status is always FAILED', () => {
  const { catalogSyncRunStatus } = require('./tc-import-catalog.js');
  assert.equal(catalogSyncRunStatus(true), 'FAILED');
  assert.equal(catalogSyncRunStatus(false), 'SUCCESS');
});


test('one missing city is quarantined as partial, two abort the snapshot', async () => {
  const rowStats = {eventId:'event-good',sessions:0,offers:0,tags:0,venue:false,city:false,hasWidgetUrl:false};
  const opts = {persistEvent: async item => {
    if (item.externalId.startsWith('unknown')) throw new CatalogRowError('Unnamed provider city not found', {reason:'UNNAMED_CITY_MISSING'});
    return rowStats;
  }, persistMetadata: async()=>{}};
  const r = await processCatalogEventRows(fakeClient(), [event('unknown1'),event('good')],opts);
  assert.equal(r.quarantinedMissingCity,1); assert.equal(r.rejectedEvents.length,1);
  const {shouldReconcileMissingCatalogRows}=require('./tc-import-catalog.js');
  assert.equal(shouldReconcileMissingCatalogRows({partial:r.rejectedEvents.length>0,skipMissingFromCatalog:false}), false);
  await assert.rejects(()=>processCatalogEventRows(fakeClient(),[event('unknown1'),event('unknown2')],opts),/more than one event with unresolved city/);
  await assert.rejects(()=>processCatalogEventRows(fakeClient(),[event('unknown1')],opts),/quarantine leaves no importable events/);
});

test('native importCatalogEvent checks unknown unnamed city before any mutation',async()=>{
  const {importCatalogEvent}=require('./tc-import-catalog.js');
  const calls=[];
  const c={async query(sql){calls.push(sql);return {rows:[]}}};
  await assert.rejects(()=>importCatalogEvent(c,event('unknown',{venue:{city:{id:'unknown',name:' '}}}),null,new Map()),e=>e instanceof CatalogRowError && e.details.reason==='UNNAMED_CITY_MISSING');
  assert.equal(calls.length,1); assert.match(calls[0],/^select id from "City"/);
});
test('editorial diff refresh requires a complete successful full snapshot',()=>{
  const {refreshAfterCompleteCatalogImport}=require('./lib/editorial-registry-refresh');
  const calls=[];const base={rootDir:'synthetic',reason:'test',refresh:(...args)=>{calls.push(args);return {ok:true,scheduled:true}}};
  for(const stats of [undefined,{}, {partial:true}])assert.equal(refreshAfterCompleteCatalogImport({...base,stats,fullSnapshot:true}).skipped,true);
  assert.equal(refreshAfterCompleteCatalogImport({...base,stats:{partial:false},fullSnapshot:false}).skipped,true);
  assert.equal(calls.length,0);
  assert.equal(refreshAfterCompleteCatalogImport({...base,stats:{partial:false},fullSnapshot:true}).scheduled,true);
  assert.deepEqual(calls,[['synthetic','test']]);
});
