import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveEventPageUrlPolicy } from './event-page-url-policy';
import { resolveReviewedEventSlotMigration, type ReviewedEventSlotMigration } from './event-slot-migration';

const slug = 'old-slot';
const fallbackPath = '/events/old-slot';
const salePath = '/events/stable?OfferSlot=slot-42&Tariff=standard';
const offer = { eventId:'original', offerId:'offer', provider:'tickets', physicalSlotId:'slot-42',
  widgetId:'widget', tariffId:'standard', startsAt:'2027-01-02T18:00:00+03:00', priceMinor:120000, currency:'RUB' };
const ready = { slug:'stable',published:true,isIndexable:true,verifiedSelectionPath:salePath };
const review = (decision: ReviewedEventSlotMigration['decision'], noindex = false,
  lifecycle: ReviewedEventSlotMigration['previous']['lifecycle'] = 'available'): ReviewedEventSlotMigration => ({
  reviewId:'audit-one', previous:{slug,canonicalPath:fallbackPath,noindex,lifecycle}, decision,
});
const explicit = (kind:'canonical' | 'redirect-301') => review({kind,oldOffer:offer,targetOffer:offer,targetSlotPath:salePath});

test('unreviewed deployment remains byte-for-byte compatible on legacy, draft, historical alias and ended', () => {
  const linked = { slug:'stable' };
  assert.deepEqual(resolveEventPageUrlPolicy({requestedSlug:slug,fallbackPath,publishedEventPage:linked}),
    {canonicalPath:fallbackPath,hasPublishedStablePage:true,isLegacyAlias:true,noindex:true});
  assert.equal(resolveEventPageUrlPolicy({requestedSlug:slug,fallbackPath,availability:'ENDED'}).noindex,true);
  assert.equal(resolveEventPageUrlPolicy({requestedSlug:slug,fallbackPath,eventPageRoute:{slug,published:false,isIndexable:false}}).noindex,true);
  assert.equal(resolveEventPageUrlPolicy({requestedSlug:slug,fallbackPath,eventPageRoute:{...ready,historicalAlias:true}}).canonicalPath,'/events/stable');
});
test('retain freezes index and canonical across publish, text edit, republish, unpublish; closed slot stays closed',()=>{
  for (const previousNoindex of [false,true]) {
    for (const linked of [null,{slug:'unrelated-published-page'},{slug:'rewritten-title'},{slug:'republished'}]) {
      const decision=resolveEventPageUrlPolicy({requestedSlug:slug,fallbackPath, publishedEventPage:linked,
        eventPageRoute:{...ready, published:Boolean(linked)},
        availability:'NO_UPCOMING', reviewedSlotMigration:review({kind:'retain'},previousNoindex,'evergreen')});
      assert.equal(decision.noindex,previousNoindex);
      assert.equal(decision.canonicalPath,fallbackPath);
    }
  }
});
test('independent canonical only for an explicitly reviewed same offer/slot with verified buyer selection',()=>{
  const decision=resolveReviewedEventSlotMigration(slug,explicit('canonical'),ready);
  assert.deepEqual(decision,{kind:'canonical',canonicalPath:'/events/stable',noindex:false});
  assert.deepEqual(resolveReviewedEventSlotMigration(slug,explicit('redirect-301'),ready),{kind:'redirect-301',location:salePath});
  for (const target of [null,{...ready,published:false},{...ready,isIndexable:false},{...ready,historicalAlias:true},
    {...ready,verifiedSelectionPath:undefined},{...ready,verifiedSelectionPath:'/events/stable?OfferSlot=other'}]) {
    assert.deepEqual(resolveReviewedEventSlotMigration(slug,explicit('redirect-301'),target),{kind:'retain',canonicalPath:fallbackPath,noindex:false});
  }
  const original = explicit('canonical');
  if(original.decision.kind!=='canonical') throw Error('fixture');
  for (const delta of [{eventId:'other'},{offerId:'other'},{physicalSlotId:'other'},{provider:'other'},{widgetId:'other'},
    {startsAt:'2027-01-03T18:00:00+03:00'},{priceMinor:120100},{currency:'USD'},{tariffId:'other'}]) {
    const mismatch: ReviewedEventSlotMigration = {
      ...original, decision: {kind:'canonical',oldOffer:offer,targetOffer:{...offer,...delta},targetSlotPath:salePath},
    };
    assert.deepEqual(resolveReviewedEventSlotMigration(slug,mismatch,ready),{kind:'retain',canonicalPath:fallbackPath,noindex:false});
  }
});
test('review binds one requested path; no-upcoming evergreen or reviewed archive stays, truly expired archive can be terminal explicitly',()=>{
  assert.equal(resolveReviewedEventSlotMigration('other-slug',explicit('canonical'),ready),null);
  for (const status of [404,410] as const) {
    const d=review({kind:'gone',status},true,'archived');
    assert.equal(resolveReviewedEventSlotMigration(slug,d,ready,'NO_UPCOMING')?.kind,'retain');
    assert.deepEqual(resolveReviewedEventSlotMigration(slug,d,ready,'ENDED'),{kind:'gone',status});
  }
  assert.equal(resolveReviewedEventSlotMigration(slug,review({kind:'gone',status:410},false,'evergreen'),ready,'ENDED')?.kind,'retain');
  assert.equal(resolveReviewedEventSlotMigration(slug,review({kind:'retain'},true,'archived'),ready,'ENDED')?.kind,'retain');
});

test('missing legacy-slot provenance never widens the previous indexability policy',()=>{
  const input = {requestedSlug:slug,fallbackPath,eventCanonicalPath:fallbackPath,availability:'AVAILABLE'};
  for (const target of [null, {...ready,published:false}, ready, {...ready, isIndexable:false}]) {
    const previous = resolveEventPageUrlPolicy({...input,eventPageRoute:target});
    assert.deepEqual(resolveEventPageUrlPolicy({...input,eventPageRoute:target,reviewedSlotMigration:undefined}),previous);
    if (target?.published) {
      assert.equal(previous.noindex,true);
      assert.equal(previous.canonicalPath,fallbackPath);
    }
    const retained = resolveEventPageUrlPolicy({...input,eventPageRoute:target,
      reviewedSlotMigration:review({kind:'retain'},true)});
    assert.equal(retained.noindex,true);
    assert.equal(retained.canonicalPath,fallbackPath);
  }
});
