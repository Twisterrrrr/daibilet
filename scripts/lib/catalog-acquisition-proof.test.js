'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {captureTeplohodWitness,ticketscloudWitness,normalizeTeplohodCityId}=require('./catalog-acquisition-proof');
test('Teplohod rejects missing, empty, duplicate and malformed roster before import',()=>{
 for(const events of [null,{},[],[{id:1},{id:'1'}],[{}]]) assert.throws(()=>captureTeplohodWitness(events,[{id:1}],true),/TEP_EVENTS/);
 assert.throws(()=>captureTeplohodWitness([{id:1}],[],true),/TEP_CITIES/);
});
test('Teplohod city identity matches import numeric normalization',()=>{
 for(const cities of [[{id:1},{id:'01'}],[{id:' 1 '},{id:1}],[{id:'NaN'}],[{id:'1.5'}],[{id:'9007199254740993'}],[{id:0}],[{id:' '}],[{id:true}]])
  assert.throws(()=>captureTeplohodWitness([{id:1}],cities,true),/TEP_CITIES_IDENTITY/);
 assert.equal(normalizeTeplohodCityId('01'),1);
 assert.equal(normalizeTeplohodCityId('2'),2);
 assert.equal(captureTeplohodWitness([{id:1}],[{id:'01'},{id:2}],true).cityCount,2);
});
test('live and fixture witnesses remain separate (not independent full approval)',()=>{
 const a=captureTeplohodWitness([{id:1}],[{id:2}],true,1),b=captureTeplohodWitness([{id:1}],[{id:2}],false,1);
 assert.equal(a.mode,'LIVE_ARRAY_OBSERVED');assert.equal(b.mode,'FIXTURE');assert.equal(a.acquisitionSha256,b.acquisitionSha256);assert.equal(a.requiresIndependentCompleteness,true);
});
function tc(){const snapshotId='fixture',now=Date.now(),catalog={sha256:'a'.repeat(64),value:{snapshotId,events:[{externalId:'one'}]}},metadata={sha256:'b'.repeat(64),value:{snapshotId,events:[{externalId:'one'}]}},summary={counts:{events:1},acquisition:{snapshotId,catalogSha256:catalog.sha256,metadataSha256:metadata.sha256,startedAt:now-2,finishedAt:now-1,statuses:{PUBLIC:1,STAND_BY:0}}};return {catalog,metadata,summary,required:true};}
test('TC exact full two-status acquisition identity is recorded but does not self-approve completeness',()=>{
 const r=ticketscloudWitness(tc());assert.equal(r.sourceCount,1);assert.equal(r.mode,'FULL_STREAM_OBSERVED');assert.equal(r.requiresIndependentCompleteness,true);
});
test('TC missing old proof is allowed only outside strict producer and mismatched proof fails',()=>{
 const x=tc();delete x.summary.acquisition;assert.throws(()=>ticketscloudWitness(x),/MISSING/);assert.equal(ticketscloudWitness({...x,required:false}),null);
 for(const change of [p=>{p.snapshotId='wrong'},p=>{p.catalogSha256='e'.repeat(64)},p=>{delete p.statuses.STAND_BY},p=>{p.finishedAt=Date.now()+1000}]){const t=tc();change(t.summary.acquisition);assert.throws(()=>ticketscloudWitness(t),/MISMATCH/);}
});
