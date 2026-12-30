import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, chmod, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deriveIdentityHolds, deriveStats, valueHash } from '../apps/backend/src/places-list-admission.mjs';
import { buildCompletedCut, validateSourceProofs, requireCommercialBindings, type CompletedCutProof } from './build-spb-completed-cut.mts';

import { prepareCombinedPublicCut } from './lib/prepare-combined-public-cut.mts';

const sha = (x: Uint8Array) => createHash('sha256').update(x).digest('hex');
const bytes = (x: unknown) => Buffer.from(JSON.stringify(x));
async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), 'completed-cut-test-'));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  const input = path.join(dir, 'input'), output = path.join(dir, 'output'), approval = path.join(dir, 'approved.json');
  await mkdir(input); await mkdir(path.join(input, 'media'));
  const builtAt=Date.now()-100, expiresAt=builtAt+60000, staleUntil=builtAt+120000;
  const native = bytes({version:3, builtAt, expiresAt, staleUntil, sessions:[{id:'test-event'}], commercialOffers:[{eventId:'test-event',offerId:null,sha256:null}], indexes:{destinationIndex:{moskva:['test-event']},venueIndex:{},slugIndex:{},catalogFacets:{}}});
  const row = { id:'test-place', slug:'test-place', name:'Synthetic fixture', city:'Москва', type:'museum', template:'institution', canonicalPath:'/venues/test-place', cityId:null, citySlug:'moskva', metroStation:null, wayToFind:null, hookFact:null, placeType:null, placeSubtype:null, shortDescription:null, nextSlot:null, hasEditorialPack:false, mustSee:false, isMainPlace:false, isIndexable:false, latitude:null,longitude:null,events:0,futureSessionCount:0,hubTags:[] };
  const rows=[row], sourceDigest=valueHash(rows), cutDigest=sha(native), cutId='synthetic-unit-test', catalogRevision='synthetic-unit-test';
  const slice={city:'moskva', query:{city:'moskva',family:'all',sort:'events',counts:'0',limit:24},generatedAt:new Date(builtAt).toISOString(),source:{sourceGeneration:cutId,sourceDigest,sourceBuiltAt:builtAt,authority:'CAPTURE_ONLY_NOT_CURRENT_AUTHORITY'},membership:{city:'moskva',method:'CAPTURED_LEGACY_QUERY',orderedIdsSha256:valueHash(rows.map(r=>r.id)),orderedRowsSha256:valueHash(rows),coverage:'OBSERVED_SCOPE_NOT_COMPLETE_AUTHORITY'},total:1,countsPending:false,stats:deriveStats(rows,[row.city]),cityFacetBasis:{kind:'SAME_SLICE'},identityHolds:deriveIdentityHolds(rows),cards:[{ordinal:0,row}]};
  const places=bytes({version:1,cities:{moskva:slice}});
  const proof: CompletedCutProof={cutId,cutDigest,builtAt,expiresAt,staleUntil,eventsNativeSha256:cutDigest,eventsCount:1,placesExtensionSha256:sha(places),placesCounts:{moskva:1},catalogRevision,placesReceipts:{moskva:{receiptId:'test-receipt',city:'moskva',cutId,cutDigest,builtAt,catalogRevision,sourceGeneration:cutId,sourceDigest}},media:{cutDigest,bindings:[]},sourceProofs:['ticketscloud','teplohod'].map((source)=>({source:source as 'ticketscloud'|'teplohod',runId:`test-${source}`,mode:'FULL',status:'SUCCESS',complete:true,rejected:0,startedAt:builtAt-2000,finishedAt:builtAt-1000,acquisitionSha256:sha(bytes(source)),sourceCount:1,importedCount:1}))};
  await writeFile(path.join(input,'native.json'),native); await writeFile(path.join(input,'places.json'),places); await writeFile(approval,bytes(proof));
  return {input,output,approval,proof,options:{input,output,approval,scope:'moskva',maxAgeMs:60_000,publishCurrent:false}};
}

test('synthetic complete approved cut preserves exact manifest and immutable V3/R4 inputs; retries idempotent', async t=>{
  const f=await fixture(t); const result=await buildCompletedCut(f.options);
  assert.equal(result.events,1); assert.equal(result.cities,1);
  assert.deepEqual(await readFile(path.join(result.directory,'manifest.json')),await readFile(f.approval));
  assert.equal((await buildCompletedCut(f.options)).directory,result.directory);
  assert.deepEqual(await readdir(f.output),[path.basename(result.directory)]);
});
test('partial, stale, order-only, duplicated and missing-provider receipt fail closed', async t=>{
  const f=await fixture(t);
  const original=structuredClone(f.proof);
  const edits: Array<(p: CompletedCutProof)=>void>=[p=>{p.sourceProofs[0].rejected=1 as 0}, p=>{p.sourceProofs[0].finishedAt-=120_000;p.sourceProofs[0].startedAt-=120_000}, p=>{p.sourceProofs[0].mode='ORDER' as 'FULL'}, p=>{p.sourceProofs[0].source='teplohod'},p=>{p.sourceProofs.pop()},p=>{p.sourceProofs[0].importedCount=0}];
  for(const edit of edits){ const proof=structuredClone(original); edit(proof); assert.throws(()=>validateSourceProofs(proof,'moskva',Date.now(),60_000),/SOURCE/); }
});
test('full city-scope mismatch, mismatched source digest and modified DTO fail before publication',async t=>{
  const f=await fixture(t);
  await assert.rejects(buildCompletedCut({...f.options,scope:'moskva,kazan'}),/PLACES_EXPECTED_CITY_SCOPE/);
  const mismatched={...f.proof,placesReceipts:{...f.proof.placesReceipts,moskva:{...f.proof.placesReceipts.moskva,sourceDigest:sha(bytes('wrong'))}}};
  await writeFile(f.approval,bytes(mismatched)); await assert.rejects(buildCompletedCut(f.options),/PLACES_SAME_CUT_OR_MEMBERSHIP_REQUIRED/);
  await writeFile(f.approval,bytes(f.proof)); await writeFile(path.join(f.input,'native.json'),bytes({version:2}));
  await assert.rejects(buildCompletedCut(f.options),/NATIVE_V3_REQUIRED/); await assert.rejects(readdir(f.output),/ENOENT/);
});
test('existing cut corruption is not accepted as idempotent',async t=>{
  const f=await fixture(t);const result=await buildCompletedCut(f.options);
  const native=path.join(result.directory,'native.json'); await chmod(native,0o600);await writeFile(native,bytes({version:2}));
  await assert.rejects(buildCompletedCut(f.options),/EXISTING_CUT_MISMATCH/);
});

test('commercial bindings must include every concrete event ID and cannot be inferred',()=>{
 const sessions=[{id:'event1',groupEventIds:['event1','event2']}];
 const first={eventId:'event1',offerId:'offer1',sha256:sha(bytes('offer1'))};const second={eventId:'event2',offerId:null,sha256:null};
 for(const commercialOffers of [undefined, [], [first], [first,first], [first,{...second,sha256:sha(bytes('invalid'))}]]) assert.throws(()=>requireCommercialBindings({sessions,commercialOffers}),/COMMERCIAL_IDENTITY_HOLD/);
 assert.doesNotThrow(()=>requireCommercialBindings({sessions,commercialOffers:[first,second]}));
});


test('commercial binding scope rejects missing representatives and repeated physical events',()=>{
 const commercialOffers=[{eventId:'a',offerId:null,sha256:null},{eventId:'b',offerId:null,sha256:null}];
 for(const groupEventIds of [[],['b']])
  assert.throws(()=>requireCommercialBindings({sessions:[{id:'a',groupEventIds}],commercialOffers}),/COMMERCIAL_GROUP_REPRESENTATIVE_HOLD/);
 for(const sessions of [
  [{id:'a',groupEventIds:['a','b']},{id:'b'}],
  [{id:'a',groupEventIds:['a','a']}],
  [{id:'a'},{id:'a'}],
 ]) assert.throws(()=>requireCommercialBindings({sessions,commercialOffers}),/COMMERCIAL_GROUP_MEMBERSHIP_HOLD/);
 assert.doesNotThrow(()=>requireCommercialBindings({sessions:[{id:'a'},{id:'b'}],commercialOffers}));
});

test('shared V3/R4 composition independently validates unique physical group membership',()=>{
 const now=Date.now(), base={version:3,builtAt:now-100,expiresAt:now+60000,staleUntil:now+120000};
 assert.throws(()=>prepareCombinedPublicCut(bytes({...base,sessions:[{id:'a',groupEventIds:['b']}]}),undefined,undefined),/NATIVE_GROUP_IDENTITY/);
 assert.throws(()=>prepareCombinedPublicCut(bytes({...base,sessions:[{id:'a',groupEventIds:['a','b']},{id:'b'}]}),undefined,undefined),/NATIVE_GROUP_MEMBERSHIP/);
});

test('a complete separately bound inventory over 256 KiB is delivered and validated', async t=>{
  const {createRequire}=await import('node:module');
  const sharp=createRequire(new URL('../apps/web/package.json',import.meta.url))('sharp');
  const f=await fixture(t);
  const image=await sharp({create:{width:2,height:2,channels:3,background:'#123456'}}).png().toBuffer();
  const asset={sha256:sha(image),mime:'image/png',bytes:image.length};
  await writeFile(path.join(f.input,'media',asset.sha256),image);
  const events=JSON.parse((await readFile(path.join(f.input,'native.json'))).toString());
  const ids=Array.from({length:800},(_,i)=>'synthetic-event-'+i);
  events.sessions=ids.map(id=>({id,imageUrl:'/images/synthetic.png'}));
  events.commercialOffers=ids.map(eventId=>({eventId,offerId:null,sha256:null}));
  events.indexes.destinationIndex.moskva=ids;
  const native=bytes(events), digest=sha(native);
  const media=bytes({cutDigest:digest,bindings:ids.map(objectId=>({role:'event-cover',objectId,url:'/images/synthetic.png',
    assetId:'fixture-asset',status:'ACCEPTED',rights:'ACTIVE',license:'fixture',attribution:'synthetic test only',original:asset,delivery:asset}))});
  assert(media.length>256*1024);
  const proof:CompletedCutProof={...f.proof,cutDigest:digest,eventsNativeSha256:digest,eventsCount:ids.length,
    media:{cutDigest:digest,inventory:{version:1,sha256:sha(media),bytes:media.length,count:ids.length}},
    placesReceipts:{moskva:{...f.proof.placesReceipts.moskva,cutDigest:digest}}};
  assert(bytes(proof).length<256*1024);
  await writeFile(path.join(f.input,'native.json'),native);
  await writeFile(path.join(f.input,'media-inventory.json'),media);
  await writeFile(f.approval,bytes(proof));
  const result=await buildCompletedCut(f.options);
  assert.deepEqual(await readFile(path.join(result.directory,'media-inventory.json')),media);
  assert.equal((await buildCompletedCut(f.options)).directory,result.directory);
  if(process.platform!=='win32'){
    const {execFileSync}=await import('node:child_process');
    const {fileURLToPath}=await import('node:url');
    const state=path.join(path.dirname(f.output),'media-delivery-state');await mkdir(state,{mode:0o700});
    const script=fileURLToPath(new URL('../deploy/scripts/catalog-delivery.py',import.meta.url));
    const run=(args:string[])=>JSON.parse(execFileSync('python3',[script,'--state',state,...args],{encoding:'utf8'}));
    assert.equal(run(['produce',result.directory]).status,'READY');
    assert.equal(run(['status']).status,'FRESH_INBOX');
    const stored=await readFile(path.join(state,'latest.tar'));
    assert(stored.length>media.length);
    const received=path.join(path.dirname(f.output),'received');await mkdir(received,{mode:0o700});
    const receiverCode='import importlib.util,sys,pathlib; p=pathlib.Path; spec=importlib.util.spec_from_file_location("delivery",sys.argv[1]); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m); f=p(sys.argv[2]).open("rb"); m.verify(f,p(sys.argv[3]).read_bytes(),p(sys.argv[4])); f.close()';
    execFileSync('python3',['-B','-c',receiverCode,script,path.join(state,'latest.tar'),f.approval,received]);
    assert.deepEqual(await readFile(path.join(received,'media-inventory.json')),media);
    assert.deepEqual(await readFile(path.join(received,'media',asset.sha256)),image);
    assert.deepEqual(await readFile(path.join(received,'native.json')),native);
    const naive=path.join(result.directory,'media-inventory.json');await chmod(naive,0o600);await writeFile(naive,Buffer.from(media).fill(0));
    assert.throws(()=>run(['produce',result.directory]));
    assert.deepEqual(await readFile(path.join(state,'latest.tar')),stored);
  }
  await writeFile(path.join(f.input,'media-inventory.json'),Buffer.from(media).fill(0));
  await assert.rejects(buildCompletedCut(f.options),/MEDIA_INVENTORY_HOLD/);
});

// Linux operational seam: the producer artifact pointer is not the runtime
// pointer. The existing packager must consume it without altering the cut.
test('Linux producer atomically advances current and packs exact approved bytes', {skip:process.platform==='win32'}, async t=>{
  const {readlink} = await import('node:fs/promises');
  const {execFileSync} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const f=await fixture(t);
  const result=await buildCompletedCut({...f.options,publishCurrent:true});
  assert.equal(await readlink(path.join(f.output,'current')),path.basename(result.directory));
  const state=path.join(path.dirname(f.output),'delivery-state');
  await mkdir(state,{mode:0o700});
  const script=fileURLToPath(new URL('../deploy/scripts/catalog-delivery.py',import.meta.url));
  const packed=JSON.parse(execFileSync('python3',[script,'--state',state,'produce',path.join(f.output,'current')],{encoding:'utf8'}).trim());
  assert.equal(packed.status??packed.kind??packed.result,'READY');
  const before=await readlink(path.join(f.output,'current'));
  const broken=structuredClone(f.proof);broken.sourceProofs[0].complete=false as unknown as true;
  await writeFile(f.approval,bytes(broken));
  await assert.rejects(buildCompletedCut({...f.options,publishCurrent:true}),/SOURCE_INCOMPLETE_OR_STALE/);
  assert.equal(await readlink(path.join(f.output,'current')),before);
});
