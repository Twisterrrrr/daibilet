import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertSourceCut,captureMediaReferences,assertQuarantinePolicy,assertCommercialHold} from './capture-spb-same-snapshot.mts';
import {prepareObservedPlacesR4, type PlacesObservation} from './lib/prepare-places-r4.mts';
import {assertPlacesListExtension,quarantinePlaceIdentityConflicts} from '../apps/backend/src/places-list-admission.mjs';

const builtAt=Date.now()-100, startedAt=builtAt-2000, finishedAt=builtAt-1000;
const expected:Parameters<typeof assertSourceCut>[1]=(['ticketscloud','teplohod'] as const).map(source=>({source,runId:`run-${source}`,mode:'FULL',status:'SUCCESS',complete:true,rejected:0,startedAt,finishedAt,sourceCount:4,importedCount:4,acquisitionSha256:'a'.repeat(64)}));
const runs:Parameters<typeof assertSourceCut>[0]=expected.map(p=>({id:p.runId,sourceId:`src_${p.source}`,status:'SUCCESS',mode:'fixture-label-does-not-prove-full',startedAt:new Date(startedAt),finishedAt:new Date(finishedAt),stats:{acquisition:{mode:p.source==='ticketscloud'?'FULL_STREAM_OBSERVED':'LIVE_ARRAY_OBSERVED',sourceCount:4,acquisitionSha256:p.acquisitionSha256},importedEvents:4,rejectedCount:0,partial:false}}));
test('two latest catalog observations match separately supplied complete provider proofs',()=>assert.doesNotThrow(()=>assertSourceCut(runs,expected,builtAt,60_000)));
test('fixture, stale, failed, partial, absent and wrong-run source evidence are rejected',()=>{
 const cases=[(r:typeof runs)=>{r[1]!.stats.acquisition!.mode='FIXTURE'},(r:typeof runs)=>{r[0]!.status='FAILED'},(r:typeof runs)=>{r[0]!.stats.partial=true},(r:typeof runs)=>{r[0]!.stats.acquisition!.acquisitionSha256='b'.repeat(64)},(r:typeof runs)=>{r[0]!.id='later-id-upsert'},(r:typeof runs)=>{r.pop()}];
 for(const edit of cases){const copy=structuredClone(runs);edit(copy);assert.throws(()=>assertSourceCut(copy,expected,builtAt,60_000),/SOURCE_CUT/)}
 assert.throws(()=>assertSourceCut(runs,expected,builtAt,500),/SOURCE_CUT/);
});
const row={id:'synthetic-place',slug:'synthetic-place',name:'Synthetic Place',city:'Москва',type:'museum',template:'institution',canonicalPath:'/venues/synthetic-place',cityId:null,citySlug:'moskva',metroStation:null,wayToFind:null,hookFact:null,placeType:null,placeSubtype:null,shortDescription:null,nextSlot:null,hasEditorialPack:false,mustSee:false,isMainPlace:false,isIndexable:false,latitude:null,longitude:null,events:0,futureSessionCount:0,hubTags:[]};
const observed:PlacesObservation={rowsByCity:{moskva:[row]},cityLabels:['Москва'],premergeIds:[row.id],membershipByCity:{moskva:[{id:row.id,memberIds:[row.id]}]},inputEvidence:{synthetic:true}};
const cutMeta={builtAt,cutId:'synthetic-observed-cut',snapshotIdentity:'synthetic-snapshot'};
test('observed public slice retains R4 capture-only authority, exact roster and actual scope',()=>{
 const p=prepareObservedPlacesR4(observed,cutMeta);assert.ok(assertPlacesListExtension(p.places,builtAt));
 const slice=p.places.cities.moskva!;assert.equal(slice.source.authority,'CAPTURE_ONLY_NOT_CURRENT_AUTHORITY');assert.equal(slice.membership.coverage,'OBSERVED_SCOPE_NOT_COMPLETE_AUTHORITY');assert.equal(slice.total,1);
 assert.equal(p.evidence.cities.moskva!.sourceDigest,slice.source.sourceDigest);
});
test('R4 membership drift, duplicate across canonical cities, empty city and unidentified input fail closed',()=>{
 const variants=[{...observed,membershipByCity:{moskva:[{id:row.id,memberIds:['foreign']}]}},{...observed,rowsByCity:{moskva:[row],kazan:[row]},membershipByCity:{...observed.membershipByCity,kazan:observed.membershipByCity.moskva!}},{...observed,rowsByCity:{moskva:[]}},{...observed,premergeIds:[row.id,row.id]}];
 for(const x of variants)assert.throws(()=>prepareObservedPlacesR4(x,cutMeta),/R4_CAPTURE/);
});

test('identity quarantine excludes all colliding members, including transitive cross-city matches, preserving the source and unique catalog rows',()=>{
 const rows=[{id:'a',slug:'same',canonicalPath:'/venues/a'}, {id:'b',slug:'same',canonicalPath:'/venues/b'}, {id:'c',slug:'other',canonicalPath:'/venues/b'}, {id:'d',slug:'unique',canonicalPath:'/venues/d'}];
 const before=structuredClone(rows); const result=quarantinePlaceIdentityConflicts(rows);
 assert.deepEqual(result.retained,[rows[3]]); assert.deepEqual(result.receipt.excludedIds,['a','b','c']);
 assert.equal(result.receipt.observedCount,4);assert.equal(result.receipt.retainedCount,1);assert.equal(result.receipt.groups.length,2);assert.deepEqual(rows,before);
 assert.throws(()=>quarantinePlaceIdentityConflicts([...rows,rows[0]]),/PLACES_QUARANTINE_INPUT/);
 assert.throws(()=>quarantinePlaceIdentityConflicts([{id:'bad',slug:'',canonicalPath:'/venues/bad'}]),/PLACES_QUARANTINE_INPUT/);
});
test('real capture quarantine requires the explicit protected-source policy and does not relax acquisition',()=>{
 assert.throws(()=>assertQuarantinePolicy(true,false,null),/QUARANTINE_PROTECTED_POLICY_REQUIRED/);
 assert.throws(()=>assertQuarantinePolicy(true,false,{sourceProofs:expected}),/QUARANTINE_PROTECTED_POLICY_REQUIRED/);
 assert.doesNotThrow(()=>assertQuarantinePolicy(true,false,{sourceProofs:expected,placesIdentityPolicy:'EXCLUDE_ALL_COLLIDING_PLACES'}));
 assert.doesNotThrow(()=>assertQuarantinePolicy(true,true,null));
 assert.doesNotThrow(()=>assertQuarantinePolicy(false,false,null));
});
test('Media observation enumerates exact references only, never grants rights or infers assets',()=>{
 const events=[{id:'e',imageUrl:'/images/events/e.webp'},{id:'without',imageUrl:null}];
 const places={cities:{moskva:{cards:[{row:{id:'p',heroImageUrl:'/images/venues/p.webp'}}]}}};
 assert.deepEqual(captureMediaReferences(events,places),[{role:'event-cover',objectId:'e',url:'/images/events/e.webp'},{role:'place-hero',objectId:'p',url:'/images/venues/p.webp'}]);
 assert.throws(()=>captureMediaReferences([...events,{id:'e',imageUrl:'/images/events/other.webp'}],places),/MEDIA_REFERENCE_CONFLICT/);
});
test('commercial HOLD is exact independently protected TC-only IDs and expires',()=>{
 const now=Date.now(),hold={policy:'MSK_VERIFIED_MISMATCH_IDS' as const,observedAt:now,evidenceSha256:'a'.repeat(64),excludedEventIds:['evt_a','evt_b']};
 assert.deepEqual(assertCommercialHold(true,{sourceProofs:[],commercialHold:hold},'TC_ONLY',now),hold);
 assert.throws(()=>assertCommercialHold(true,{sourceProofs:[],commercialHold:hold},'ALL',now),/COMMERCIAL_HOLD_PROTECTED_POLICY_REQUIRED/);
 assert.throws(()=>assertCommercialHold(true,{sourceProofs:[],commercialHold:{...hold,observedAt:now-7200001}},'TC_ONLY',now),/COMMERCIAL_HOLD_PROTECTED_POLICY_REQUIRED/);
 assert.throws(()=>assertCommercialHold(true,{sourceProofs:[],commercialHold:{...hold,excludedEventIds:['evt_a','evt_a']}},'TC_ONLY',now),/COMMERCIAL_HOLD_PROTECTED_POLICY_REQUIRED/);
 assert.equal(assertCommercialHold(false,null,'ALL',now),undefined);
});
