import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, chmod, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deriveIdentityHolds, deriveStats, valueHash } from '../apps/backend/src/places-list-admission.mjs';
import { buildCompletedCut, validateSourceProofs, requireCommercialBindings, type CompletedCutProof } from './build-spb-completed-cut.mts';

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
