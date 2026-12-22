import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { eventPagePreparedOrLegacy, readEventPagePrepared } from './eventpage-prepared-reader.mjs';

const schema = 'eventpage-prepared-public-v1';
const generation = { epoch: '497', catalogSha256: 'a'.repeat(64), inputsSha256: 'b'.repeat(64) };
const destinations = [
  {name:'Москва',type:'city',slug:'moscow',sourceSlug:'moskva',categories:[],events:2,venues:3},
  {name:'Московская область',type:'region',slug:'moskovskaya-oblast',categories:[],events:7,venues:10},
];
const recommendations = [
  {id:'ev-a',slug:'slot-a',eventPageSlug:'owned-a',kind:'SINGLE',title:'A',purchaseReady:true},
  {id:'ev-b',slug:'slot-b',kind:'RECURRING',title:'B'},
];
const sha = (body: Buffer) => createHash('sha256').update(body).digest('hex');
async function fixture(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), 'eventpage-packed-'));
  t.after(() => rm(path,{recursive:true,force:true}));
  const authorityPath=join(path,'authorized.json');
  let time=10_000;
  const bundle=async (extra={})=>{
    const bytes=Buffer.from(JSON.stringify({schema,generation,destinations,recommendations,...extra}));
    const sha256=sha(bytes), filename=join(path,sha256+'.json');
    await writeFile(filename,bytes);
    return {sha256,filename,validFrom:0,validUntil:30000};
  };
  const select=async (bundles: Awaited<ReturnType<typeof bundle>>[], a=generation) =>
    writeFile(authorityPath,JSON.stringify({schema,generation:a,bundles:bundles.map(({filename,...r})=>r)}));
  const options={authorityPath,bundleDir:path,now:()=>time};
  return {bundle,select,options, read:()=>readEventPagePrepared(options), time:(x:number)=>{time=x;}};
}

test('preserves the entire city+region directory and exact ordered recovery fields',async t=>{
  const f=await fixture(t); await f.select([await f.bundle()]);
  const x=await f.read();
  assert.deepEqual(x?.destinations,destinations);
  assert.deepEqual(x?.recommendations,recommendations);
});

test('uses independently listed reserve only within the exact authorized generation and lease',async t=>{
  const f=await fixture(t); const a=await f.bundle({testMarker:1}), b=await f.bundle({testMarker:2});
  await f.select([a,b]); await writeFile(a.filename,'corrupt');
  assert.deepEqual((await f.read())?.recommendations,recommendations);
  await f.select([a,b],{...generation,epoch:'498'});
  assert.equal(await f.read(),null);
  await f.select([b]); f.time(30_000);
  assert.equal(await f.read(),null);
});

test('rejects corrupt, absent, foreign-source, and changed authority without using stock',async t=>{
  const f=await fixture(t);
  let stock=0;
  const run=async (field:'destinations'|'recommendations')=>eventPagePreparedOrLegacy({
    enabled:true,scope:'event-page',field,prepared:f.read,legacy:async()=>{stock++;throw Error('full catalog loader trap');},
  });
  assert.deepEqual(await run('destinations'),[]);
  const wrong=await f.bundle({generation:{...generation,inputsSha256:'f'.repeat(64)}});
  await f.select([wrong]);
  assert.deepEqual(await run('recommendations'),[]);
  await writeFile(f.options.authorityPath,'malformed');
  assert.deepEqual(await run('destinations'),[]);
  assert.equal(stock,0);
  const a=await f.bundle(); await f.select([a]);
  let count=0;
  const wrapped=async (p:string)=>{
    const buf=await readFile(p);
    if(p===f.options.authorityPath&&++count===2) return Buffer.from('{}');
    return buf;
  };
  assert.equal(await readEventPagePrepared({...f.options,read:wrapped}),null);
});

test('enabled valid never reaches legacy; OFF and foreign scope keep it',async t=>{
  const f=await fixture(t); await f.select([await f.bundle()]);
  let stock=0, reads=0;
  const base={field:'recommendations' as const,prepared:async()=>{reads++;return f.read();},legacy:async()=>{stock++;return [];}};
  assert.deepEqual(await eventPagePreparedOrLegacy({...base,enabled:false,scope:'event-page'}),[]);
  assert.deepEqual(await eventPagePreparedOrLegacy({...base,enabled:true}),[]);
  assert.equal(stock,2);assert.equal(reads,0);
  assert.deepEqual(await eventPagePreparedOrLegacy({...base,enabled:true,scope:'event-page'}),recommendations);
  assert.equal(stock,2);assert.equal(reads,1);
});

test('a distinct directory-only reserve is readable when primary is missing or expired', async (t) => {
  const primary = await fixture(t);
  const reserve = await fixture(t);
  const independentGeneration = { ...generation, inputsSha256: 'c'.repeat(64) };
  const fallback = await reserve.bundle({ generation: independentGeneration, recommendations: [] });
  await reserve.select([fallback], independentGeneration);
  assert.notEqual(primary.options.authorityPath, reserve.options.authorityPath);
  assert.equal(await primary.read(), null);
  const approved = await reserve.read();
  assert.deepEqual(approved?.destinations, destinations);
  assert.deepEqual(approved?.recommendations, []);
  const expired = await primary.bundle();
  await primary.select([expired]);
  primary.time(expired.validUntil);
  assert.equal(await primary.read(), null);
  assert.deepEqual((await reserve.read())?.destinations, destinations);
  reserve.time(fallback.validUntil);
  assert.equal(await reserve.read(), null);
});

test('a directory reserve rejects bytes not matching its own approval', async (t) => {
  const reserve = await fixture(t);
  const fallback = await reserve.bundle({ recommendations: [] });
  await reserve.select([fallback]);
  await writeFile(fallback.filename, JSON.stringify({ schema, generation, destinations, recommendations }));
  assert.equal(await reserve.read(), null);
});
