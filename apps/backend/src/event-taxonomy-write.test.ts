import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  readPreparedEventTaxonomy,
  resolveEventTaxonomy,
} from './catalog-taxonomy.js';
import { saveReviewedEventCatalogType } from './event-taxonomy-write.js';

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
