import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPublicVenuePageCache} from './public-venue-page-cache.js';
import fs from 'node:fs';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
const gate = () => { let resolve, reject; const promise = new Promise((r,j)=>{resolve=r;reject=j}); return {promise,resolve,reject}; };
test('concurrent same trimmed key coalesces, distinct exact case stays distinct, success and null TTL', async()=>{
  let time=0, calls=[];
  const cache=createPublicVenuePageCache(async s=>{calls.push(s);return s==='missing'?null:{venue:{id:s.trim()},sessions:[],relatedVenues:[],pdp:{variant:'museum',content:{summary:'Museum'}},stats:{events:0,categories:0}}},()=>time);
  const [a,b]=await Promise.all([cache.read('Venue'),cache.read(' Venue ')]);
  assert.deepEqual(a,b);assert.equal(a.pdp.content.summary,'Museum');
  assert.equal((await cache.read('venue')).venue.id,'venue');
  await cache.read('missing');await cache.read('missing');assert.equal(calls.length,3);
  time=300000;await cache.read('missing');assert.equal(calls.length,4);
});
test('LRU entry limit and byte budget; oversize returned intact but not retained',async()=>{
  let calls=0;
  const cache=createPublicVenuePageCache(async s=>{calls++;return {id:s}},()=>0);
  for(let i=0;i<64;i++)await cache.read(String(i));
  await cache.read('0');await cache.read('64');await cache.read('0');assert.equal(calls,65);
  await cache.read('1');assert.equal(calls,66);
  let loads=0;const sized=createPublicVenuePageCache(async s=>{loads++;return {id:s,body:'x'.repeat(s==='large'?600000:400000)}},()=>0);
  for(let i=0;i<22;i++)await sized.read(String(i));
  await sized.read('0');assert.equal(loads,23);
  assert.equal((await sized.read('large')).body.length,600000);await sized.read('large');assert.equal(loads,25);
});
test('force replacement and generation clear retain real active slots; obsolete completion cannot cache',async()=>{
  const loads=[];const cache=createPublicVenuePageCache(()=>{const x=gate();loads.push(x);return x.promise},()=>0);
  const a=cache.read('a');const rejected=assert.rejects(a,/public_places_busy/);
  await Promise.resolve();const b=cache.read('a',true);const joined=cache.read('a',true);
  await Promise.resolve();loads[1].resolve({id:'new'});assert.deepEqual(await b,await joined);
  loads[0].resolve({id:'old'});await rejected;assert.equal((await cache.read('a')).id,'new');
  const c=cache.read('c');const invalid=assert.rejects(c,/public_places_busy/);await Promise.resolve();
  cache.clear();const d=cache.read('c');await Promise.resolve();loads[3].resolve({id:'fresh'});await d;
  loads[2].resolve({id:'obsolete'});await invalid;assert.equal((await cache.read('c')).id,'fresh');
});
test('ordinary concurrent distinct requests bounded until settle; failures are not negative cached',async()=>{
 const loads=[];const cache=createPublicVenuePageCache(()=>{const x=gate();loads.push(x);return x.promise},()=>0);
 const jobs=Array.from({length:8},(_,i)=>cache.read(String(i)));const settled=Promise.allSettled(jobs);
 await Promise.resolve();await assert.rejects(cache.read('extra'),e=>e.statusCode===503);
 loads[0].reject(Error('read failed'));await Promise.resolve();await new Promise(setImmediate);
 const retry=cache.read('0');await Promise.resolve();loads[8].resolve({id:'recovered'});assert.equal((await retry).id,'recovered');
 for(const [i,g] of loads.slice(1,8).entries())g.resolve({id:String(i+1)});
 assert.equal((await settled).filter(x=>x.status==='fulfilled').length,7);
});
test('actual DTO entry wrapper keeps complete PDP, SEO fallback, missing and READY gate',async()=>{
 const source=fs.readFileSync(new URL('./public-venue.dto.ts',import.meta.url),'utf8');
 const a=source.indexOf('const pageCache ='); const b=source.indexOf('let legacyDb',a);
 const c=source.indexOf('export async function buildPublicVenueDto'); const d=source.indexOf('export async function buildPublicVenueEventCountsDto',c);
 const payload={venue:{id:'v',slug:'museum',name:'Museum',city:'SPb'},sessions:[{id:'s'}],relatedVenues:[{id:'r'}],stats:{events:1,categories:1}};
 let calls=0, docStatus='READY';
 const entry=vm.runInNewContext(stripTypeScriptTypes((source.slice(a,b)+source.slice(c,d)).replaceAll('export ',''))+'\n({buildPublicVenueDto,pageCache})',{
  createPublicVenuePageCache,getLegacyDb:()=>({}),buildPublicVenuePage:async(_,s)=>{calls++;return s==='missing'?null:payload},
  prisma:{pdpDocument:{findUnique:async()=>({variant:'museum',status:docStatus,content:{summary:'Known source'}})}},console
 });
 const [x,y]=await Promise.all([entry.buildPublicVenueDto('museum'),entry.buildPublicVenueDto('museum')]);
 assert.equal(calls,1);assert.equal(x,y);assert.equal(x.venue.canonicalPath,'/venues/museum');assert.equal(x.venue.seoH1,'Museum');assert.equal(x.sessions[0].id,'s');assert.equal(x.relatedVenues[0].id,'r');assert.equal(x.pdp.content.summary,'Known source');
 docStatus='DRAFT';assert.equal((await entry.buildPublicVenueDto('museum',true)).pdp,null);
 assert.equal(await entry.buildPublicVenueDto('missing'),null);
});
