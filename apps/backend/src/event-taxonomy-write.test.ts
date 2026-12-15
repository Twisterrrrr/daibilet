import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  readPreparedEventTaxonomy,
  resolveImportedEventSubtype,
  isPreparedCatalogTypeEnabled,
  requiresPreparedCatalogEvent,
  resolveEventTaxonomy,
} from './catalog-taxonomy.js';
import { replaceReviewedEventCatalogType, saveReviewedEventCatalogType } from './event-taxonomy-write.js';

test('saved catalog mode never invokes the legacy resolver, even for null or unexpected types', () => {
  const forbidden = () => { throw new Error('unexpected live taxonomy computation'); };
  assert.equal(readPreparedEventTaxonomy('concerts', forbidden, true).subcategory?.slug, 'concerts');
  assert.deepEqual(readPreparedEventTaxonomy(null, forbidden, true), { category: null, subcategory: null });
  assert.deepEqual(readPreparedEventTaxonomy('lectures', forbidden, true), { category: null, subcategory: null });
  assert.equal(
    readPreparedEventTaxonomy('shows', () => resolveEventTaxonomy({title:'Concert', tags:['concerts']}), false)
      .subcategory?.slug, 'concerts',
  );
});

test('write requires review, rejects unknown types and does not replace a prepared type', async () => {
  const calls: unknown[] = [];
  let applied = false;
  const db = { event: { async updateMany(args: unknown) {
    calls.push(args);
    if (applied) return { count: 0 };
    applied = true; return { count: 1 };
  } } };
  const at = new Date('2026-12-15T00:00:00Z');
  await assert.rejects(saveReviewedEventCatalogType(db, {eventId:'e1',subtype:'lectures',reviewed:true},at));
  await assert.rejects(saveReviewedEventCatalogType(db, {eventId:'bad id',subtype:'shows',reviewed:true},at));
  assert.equal(calls.length,0);
  assert.equal(await saveReviewedEventCatalogType(db,{eventId:'e1',subtype:'concerts',reviewed:true},at),true);
  assert.equal(await saveReviewedEventCatalogType(db,{eventId:'e1',subtype:'shows',reviewed:true},at),false);
  assert.deepEqual(calls[0],{where:{id:'e1',catalogReadPreparedAt:null},data:{catalogReadSubtype:'concerts',catalogReadPreparedAt:at}});
});

test('import uses explicit taxonomy, prefers a stored primary and leaves conflicting/unmeasured candidates unprepared', () => {
  assert.equal(resolveImportedEventSubtype('sub_museums_exhibitions', ['concert', 'show']), 'exhibitions');
  assert.equal(resolveImportedEventSubtype(null, ['exhibition', 'sub_museums_exhibitions', 'night']), 'exhibitions');
  assert.equal(resolveImportedEventSubtype(null, ['exhibition', 'show']), null);
  assert.equal(resolveImportedEventSubtype(null, ['Amazing exhibition downtown']), null);
});

test('editorial corrections require the previous saved value and never change an unprepared event', async () => {
  const calls: unknown[] = [];
  const db = { event: { async updateMany(args: unknown) {
    calls.push(args);
    return { count: calls.length === 1 ? 1 : 0 };
  } } };
  const at = new Date('2026-12-15T00:00:00Z');
  const change = { eventId: 'e1', subtype: 'museums', expectedSubtype: 'exhibitions', reviewed: true as const };
  assert.equal(await replaceReviewedEventCatalogType(db, change, at), true);
  assert.equal(await replaceReviewedEventCatalogType(db, change, at), false);
  assert.deepEqual(calls[0], {
    where: { id: 'e1', catalogReadPreparedAt: { not: null }, catalogReadSubtype: 'exhibitions' },
    data: { catalogReadSubtype: 'museums', catalogReadPreparedAt: at },
  });
});
test('rollout rollback restores legacy types but keeps pending visibility gated', () => {
  const mode = { DAIBILET_EVENTS_SAVED_TAXONOMY: 'rollback' };
  assert.equal(isPreparedCatalogTypeEnabled(mode), false);
  assert.equal(requiresPreparedCatalogEvent(mode), true);
  assert.equal(requiresPreparedCatalogEvent({ DAIBILET_EVENTS_SAVED_TAXONOMY: '0' }), false);
});