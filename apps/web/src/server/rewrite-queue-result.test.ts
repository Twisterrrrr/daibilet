import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRewriteQueueResult as read, combineRewriteQueueResults as combine, type RewriteQueueResult } from './rewrite-queue-result.ts';

const row = {id:'test', eventId:'synthetic-event', status:'APPROVED', priority:null,
  sourceText:'synthetic source', draftText:null, finalText:'synthetic final',
  model:null, qaFlags:[{code:'TEST',message:'synthetic flag'}], eventTitle:null,
  eventSlug:null, city:null, updatedAt:'2026-12-29T00:00:00Z'};

const ready = {kind:'ready',data:{items:[],counts:{}}} as const;
test('empty successful response stays ready', async () => {
  assert.deepEqual(await read(async()=>Response.json({items:[],counts:{}})),ready);
});
test('non-success response does not produce empty queue', async () => {
  for (const status of [401,403]) assert.deepEqual(await read(async()=>new Response('synthetic private details',{status})),{kind:'denied'});
  for (const status of [404,429,500,503]) assert.deepEqual(await read(async()=>new Response('synthetic private details',{status})),{kind:'unavailable'});
});
test('transport and parse failure remain unavailable', async () => {
  assert.deepEqual(await read(async()=>{throw new Error('synthetic private details')}),{kind:'unavailable'});
  assert.deepEqual(await read(async()=>new Response('invalid json')),{kind:'unavailable'});
});
test('missing or malformed payload is not empty queue', async () => {
  for (const value of [null,{}, {items:[]},{items:{},counts:{}},{items:[],counts:[]}]) {
    assert.deepEqual(await read(async()=>Response.json(value)),{kind:'unavailable'});
  }
});
test('successful payload preserves data', async () => {
  const payload={items:[row],counts:{APPROVED:1}};
  assert.deepEqual(await read(async()=>Response.json(payload)),{kind:'ready',data:payload});
});
test('publication cannot present a partial queue as success', () => {
  const empty: RewriteQueueResult={kind:'ready',data:{items:[],counts:{}}};
  assert.deepEqual(combine(empty,empty),empty);
  assert.deepEqual(combine(empty,{kind:'unavailable'}),{kind:'unavailable'});
  assert.deepEqual(combine({kind:'denied'},empty),{kind:'denied'});
  assert.deepEqual(combine({kind:'unavailable'},{kind:'denied'}),{kind:'denied'});
});

test('invalid nested rows fail closed as unavailable UI data', async () => {
  for (const bad of [null, {}, {id:'test'}, {...row, qaFlags:null}, {...row,qaFlags:[{}]},
    {...row,sourceText:null}, {...row,city:123}, {...row,updatedAt:0}]) {
    assert.deepEqual(await read(async()=>Response.json({items:[row,bad],counts:{APPROVED:2}})),{kind:'unavailable'});
  }
});
test('invalid counts are not displayed', async () => {
  for (const counts of [{APPROVED:'1'}, {APPROVED:-1}, {APPROVED:1.5}, {APPROVED:null}]) {
    assert.deepEqual(await read(async()=>Response.json({items:[row],counts})),{kind:'unavailable'});
  }
});
