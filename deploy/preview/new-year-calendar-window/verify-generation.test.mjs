import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { buildLandingScheduleGeneration as build, assertLandingScheduleGeneration as check, LandingScheduleGenerationMismatch, selectCalendarPhysicalExternalId as provider } from '../../../apps/backend/src/landing-preview-schedule.ts';

const window = { from:'2026-12-20', to:'2027-01-14' };
const first = { id:'slot-a', eventId:'physical-a', vacant:3, purchaseUrl:'https://ticketscloud.com/?event=fixture-a' };
const second = { id:'slot-b', eventId:'physical-b', vacant:9, purchaseUrl:'https://ticketscloud.com/?event=fixture-b' };
const facets = { sizes: [2] };
const id = (row) => row;

test('identical projections in separate node workers match, including any process wall clock', () => {
  const url = new URL('../../../apps/backend/src/landing-preview-schedule.ts', import.meta.url);
  const args = JSON.stringify([window, 200, [first, second], facets]);
  const out=spawnSync(process.execPath, ['--input-type=module','-e', `import { buildLandingScheduleGeneration as b } from '${url.href}'; console.log(b(...${args},x=>x));`], {encoding:'utf8'});
  assert.equal(out.status,0,out.stderr);
  assert.equal(out.stdout.trim(),build(window,200,[first,second],facets,id));
});

test('carry generation for continuation; bound any physical, stock, widget, order, date, size or facet change', () => {
  const expected = build(window,200,[first,second],facets,id);
  check(0,undefined,expected);
  check(200,expected,expected);
  assert.throws(()=>check(200,undefined,expected), LandingScheduleGenerationMismatch);
  for (const changed of [
    build(window,200,[{...first,eventId:'new-physical'},second],facets,id),
    build(window,200,[{...first,vacant:0},second],facets,id),
    build(window,200,[{...first,purchaseUrl:second.purchaseUrl},second],facets,id),
    build(window,200,[second,first],facets,id),
    build({...window,to:'2027-01-13'},200,[first,second],facets,id),
    build(window,100,[first,second],facets,id),
    build(window,200,[first,second],{sizes:[1]},id),
  ]) assert.throws(()=>check(200,expected,changed),LandingScheduleGenerationMismatch);
});

test('a same-provider sibling, source mismatch, missing or ambiguous link cannot receive a false CTA', () => {
  const event = { provider:'TICKETSCLOUD', sourceId:'source-a', externalId:'event-a' };
  const link = { sourceId:'source-a', externalParentId:'event-a', externalId:'session-a' };
  assert.equal(provider(event,[link]),'session-a');
  assert.equal(provider(event,[{...link,externalParentId:'event-b'}]),null);
  assert.equal(provider(event,[{...link,sourceId:'source-b'}]),null);
  assert.equal(provider(event,[link,{...link,externalId:'second'}]),null);
  assert.equal(provider(event,[]),null);
  assert.equal(provider({...event,provider:'TEPLOHOD',externalId:'991818'},[]),'991818');
});

test('dense group is transported in ordered fragments without raising the physical slot cap',async()=>{
  const {splitNewYearScheduleSlots}=await import('../../../packages/contracts/src/catalog.ts');
  const rows=Array.from({length:201},(_,i)=>'slot-'+i);
  const parts=splitNewYearScheduleSlots(rows);
  assert.deepEqual(parts.map(x=>x.length),[96,96,9]);
  assert.deepEqual(parts.flat(),rows);
});

test('canonical metadata ignores mutable schedule fields and order, but never immutable display data',async()=>{
  const {canonicalNewYearScheduleMetadata}=await import('../../../packages/contracts/src/catalog.ts');
  const first={ id:'display-id',title:'real title',description:'real body',imageUrl:'/good',rating:{value:4,count:16},
    startsAt:'2026-12-22',upcomingSlots:[{id:'preview-only'}],purchaseUrl:'https://example.invalid/representative' };
  const same={ rating:{count:16,value:4}, imageUrl:'/good',description:'real body',title:'real title',id:'display-id',
    startsAt:'2026-12-24',upcomingSlots:[{id:'authoritative'}],purchaseUrl:null,sessionCount:24 };
  assert.equal(canonicalNewYearScheduleMetadata(first),canonicalNewYearScheduleMetadata(same));
  assert.notEqual(canonicalNewYearScheduleMetadata(first),canonicalNewYearScheduleMetadata({...same,imageUrl:'/stale'}));
  assert.notEqual(canonicalNewYearScheduleMetadata(first),canonicalNewYearScheduleMetadata({...same,title:'stale title'}));
});
