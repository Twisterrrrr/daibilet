import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { buildPreparedSitemapPair, preparedSitemapResponse, readPreparedSitemap,
  rollbackPreparedSitemapPair, type SitemapReceipt } from './prepared-sitemap-pair';

const makeXml = (tag: string) => '<?xml version="1.0" encoding="UTF-8"?>\n'
  + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>https://www.example.com/'
  + tag + '</loc></url>\n</urlset>\n';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'prepared-sitemap-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const scope = 'web-release-url-rules';
  const receiptFile = join(dir, 'receipt.json');
  let now = 50_000;
  const receipt = (sequence: number, validUntil=150_000): SitemapReceipt => ({
    scope, sequence, validFrom: 0, validUntil,
    revisions: { r2:'a'.repeat(64), freshness:'b'.repeat(64), eventPage:'c'.repeat(64),
      landings:'d'.repeat(64), calendar:'e'.repeat(64) },
    counts: {catalogItems:7, freshness:12, eventPages:4, landingChecks:9},
  });
  const set = async (r: SitemapReceipt) => writeFile(receiptFile, JSON.stringify(r));
  const publish = async (tag: string, build?: () => Promise<{events:string;landings:string}>) =>
    buildPreparedSitemapPair({dir,scope,receiptFile,clock:()=>now,build: build ??
      (async () => ({events:makeXml('events-'+tag),landings:makeXml('landings-'+tag)}))});
  const get = (chunk: 'events'|'landings'='events') => readPreparedSitemap(dir,scope,chunk,()=>now);
  return {dir,scope,receipt,receiptFile,set,publish,get,setClock:(time:number)=>{now=time},clock:()=>now};
}

test('publishes both exact bytes, survives a new reader and rolls back without lowering watermark',async t=>{
  const f=await fixture(t);
  await f.set(f.receipt(1)); await f.publish('a');
  const b=f.receipt(2); b.revisions.eventPage='f'.repeat(64);
  await f.set(b); await f.publish('b');
  assert.equal((await f.get())?.xml.toString(),makeXml('events-b'));
  assert.equal((await f.get('landings'))?.xml.toString(),makeXml('landings-b'));
  assert.equal(await rollbackPreparedSitemapPair(f.dir,f.scope,f.clock),1);
  assert.equal((await f.get())?.xml.toString(),makeXml('events-a'));
  await assert.rejects(f.publish('b-again'),/not newer/);
});
test('source error or receipt change preserves the prior pair',async t=>{
  const f=await fixture(t);await f.set(f.receipt(1));await f.publish('a');
  await f.set(f.receipt(2));
  await assert.rejects(f.publish('b',async()=>{throw new Error('incomplete source')}),/incomplete source/);
  await assert.rejects(f.publish('b',async()=>{await f.set(f.receipt(3));return {events:makeXml('b'),landings:makeXml('b')};}),/changed/);
  assert.equal((await f.get())?.xml.toString(),makeXml('events-a'));
});
test('corrupt paired bytes fall back as a pair; a later publish retains the last good reserve',async t=>{
  const f=await fixture(t);await f.set(f.receipt(1));await f.publish('a');
  await f.set(f.receipt(2));await f.publish('b');
  const p=JSON.parse(await readFile(join(f.dir,'pointer.json'),'utf8'));
  await writeFile(join(f.dir,p.current.directory,'landings.xml'),makeXml('mismatched'));
  assert.equal((await f.get())?.xml.toString(),makeXml('events-a'));
  assert.equal((await f.get('landings'))?.xml.toString(),makeXml('landings-a'));
  await f.set(f.receipt(3));await f.publish('c');
  assert.equal(await rollbackPreparedSitemapPair(f.dir,f.scope,f.clock),1);
});
test('no bundle, wrong scope or expiry never invoke an HTTP fallback',async t=>{
  const f=await fixture(t);assert.equal(await f.get(),null);
  const missing=await preparedSitemapResponse(f.dir,f.scope,'events',{},300);
  assert.equal(missing.status,503);
  assert.equal(missing.headers.get('cache-control'),'no-store');
  await f.set(f.receipt(1,51_002));await f.publish('a');
  assert.equal(await readPreparedSitemap(f.dir,'different-scope','events',f.clock),null);
  assert.equal((await f.get())?.remainingSeconds,1);
  f.setClock(51_002);assert.equal(await f.get(),null);
});
test('rejects partial, malformed, or expired candidate without creating a pointer',async t=>{
  const f=await fixture(t);await f.set(f.receipt(1));
  await assert.rejects(f.publish('a',async()=>({events:makeXml('a'),landings:'broken'})),/Malformed/);
  await assert.rejects(f.publish('a',async()=>{f.setClock(160_000);return {events:makeXml('a'),landings:makeXml('a')};}),/expired/);
  assert.equal(await f.get(),null);
});
