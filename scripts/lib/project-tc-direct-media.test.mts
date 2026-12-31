import test from 'node:test';
import assert from 'node:assert/strict';
import {indexTcOriginalMedia,projectTcDirectMedia} from './project-tc-direct-media.mts';
import type {PlacesObservation} from './prepare-places-r4.mts';
const original='https://ticketscloud-prod.storage.yandexcloud.net/production/image/2026-12/abcdef.jpg';
const wrong='https://ticketscloud-prod.storage.yandexcloud.net/production/image/2026-12/defabc.jpg';
test('exact acquired PUBLIC member URL preserved; other media withheld without fabricated rights',()=>{
 const images=indexTcOriginalMedia([{externalId:'a',status:'PUBLIC',imageUrl:original},{externalId:'b',status:'STAND_BY',imageUrl:wrong}],2);
 const events=[
  {id:'group',groupEventIds:['group','evt_a'],offerSourceCode:'TICKETSCLOUD',imageUrl:original},
  {id:'foreign',groupEventIds:['foreign'],offerSourceCode:'TICKETSCLOUD',imageUrl:original},
  {id:'evt_b',offerSourceCode:'TICKETSCLOUD',imageUrl:wrong},
  {id:'other',offerSourceCode:'TEPLOHOD',imageUrl:original},
  {id:'local',offerSourceCode:'TICKETSCLOUD',imageUrl:'/images/generated/a.jpg'},
  {id:'evt_a',offerSourceCode:'TICKETSCLOUD',imageUrl:wrong}
 ];
 const place={id:'p',heroImageUrl:original};
 const observed:PlacesObservation={rowsByCity:{moskva:[place]},cityLabels:[],premergeIds:['p'],membershipByCity:{moskva:[{id:'p',memberIds:['p']}]},inputEvidence:{previous:'exact'}};
 const result=projectTcDirectMedia(events,observed,{images,sourceRunId:'tc',acquisitionSha256:'a'.repeat(64),catalogSha256:'b'.repeat(64)});
 assert.deepEqual(events.map(e=>e.imageUrl),[original,null,null,null,null,original]);
 assert.equal(place.heroImageUrl,null);
 assert.equal(result.providerCandidates[0]?.sourceEventId,'evt_a');
 assert.equal(result.providerCandidates.length,2);
 assert.equal(result.evidence.heldEvents,4);
 assert.equal(result.evidence.recoveredOwnSource,1);
 assert.equal(result.evidence.heldPlaces,1);
 assert.equal(result.evidence.status,'OBSERVED_SOURCE_URLS_NOT_RIGHTS_APPROVAL');
});
test('acquisition media index rejects duplicate transformed event IDs and count drift',()=>{
 assert.throws(()=>indexTcOriginalMedia([{externalId:'a'}],2),/TC_MEDIA_ACQUISITION_HOLD/);
 assert.throws(()=>indexTcOriginalMedia([{externalId:'a-b'},{externalId:'a_b'}],2),/TC_MEDIA_ACQUISITION_HOLD/);
});
