import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { buildPreparedEventsSitemap, preparedSitemapResponse, readPreparedSitemap,
  rollbackPreparedEventsSitemap, type SitemapReceipt } from './prepared-events-sitemap';

const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const xml = (tag: string) => '<?xml version="1.0" encoding="UTF-8"?>\n'
  + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url><loc>https://example.test/events/'
  + tag + '</loc><lastmod>2026-12-21T00:00:00.000Z</lastmod></url>\n</urlset>\n';
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'prepared-events-test-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const scope = 'web-release-url-rules';
  const receiptFile = join(dir, 'receipt.json');
  let now = Date.now(), receiptSha256 = '';
  const receipt = (sequence: number, validUntil=now+150_000): SitemapReceipt => ({
    scope, sequence, validFrom: 0, validUntil,
    revisions: {r2:'a'.repeat(64), freshness:'b'.repeat(64), eventPage:'c'.repeat(64), calendar:'e'.repeat(64)},
    counts: {catalogItems:7, freshness:12, eventPages:4},
  });
  const set = async (r: SitemapReceipt) => {
    const bytes = JSON.stringify(r); receiptSha256=sha(bytes); await writeFile(receiptFile,bytes);
  };
  const publish = async (tag: string, build?: () => Promise<{events:string}>, receiptPin=receiptSha256) =>
    buildPreparedEventsSitemap({dir,scope,receiptFile,receiptSha256:receiptPin,clock:()=>now,
      build:build ?? (async()=>({events:xml(tag)}))});
  const get = () => readPreparedSitemap(dir,scope,'events',()=>now);
  const pointer = async () => JSON.parse((await readFile(join(dir,'pointer.json'))).toString());
  return {dir,scope,receipt,receiptFile,set,publish,get,pointer,setClock:(n:number)=>{now=n},clock:()=>now};
}
test('publishes immutable exact XML with no loc or lastmod rewrite; rollback does not lower watermark',async t=>{
  const f=await fixture(t); await f.set(f.receipt(1)); await f.publish('a');
  await f.set(f.receipt(2)); await f.publish('b');
  assert.equal((await f.get())?.xml.toString(),xml('b'));
  assert.equal(await rollbackPreparedEventsSitemap(f.dir,f.scope,f.clock),1);
  assert.equal((await f.get())?.xml.toString(),xml('a'));
  await assert.rejects(f.publish('b-again'),/not newer/);
});
test('source failure, wrong receipt fingerprint and rotation never advance pointer',async t=>{
  const f=await fixture(t); await f.set(f.receipt(1)); await f.publish('a');const before=await f.pointer();
  await f.set(f.receipt(2));await assert.rejects(f.publish('b',undefined,'f'.repeat(64)),/fingerprint/);
  await assert.rejects(f.publish('b',async()=>{throw Error('incomplete source')}),/incomplete source/);
  await assert.rejects(f.publish('b',async()=>{await f.set(f.receipt(3));return {events:xml('b')};}),/fingerprint/);
  assert.deepEqual(await f.pointer(),before);assert.equal((await f.get())?.xml.toString(),xml('a'));
});
test('changed manifest or XML falls back only to a still-eligible previous version',async t=>{
  const f=await fixture(t); await f.set(f.receipt(1));await f.publish('a');await f.set(f.receipt(2));await f.publish('b');
  const p=await f.pointer(),manifest=join(f.dir,p.current.directory,'manifest.json');
  await writeFile(manifest,'{}');
  assert.equal((await f.get())?.xml.toString(),xml('a'));
  await writeFile(join(f.dir,p.previous.directory,'events.xml'),xml('altered'));
  assert.equal(await f.get(),null);
});
test('missing/removed/invalid pointer and expired reserve never serve stale dynamic XML',async t=>{
  const f=await fixture(t); assert.equal(await f.get(),null);
  const resp=await preparedSitemapResponse(f.dir,f.scope,'events',{},300);
  assert.equal(resp.status,503);assert.equal(resp.headers.get('cache-control'),'no-store');
  await f.set(f.receipt(1,f.clock()+1_700));await f.publish('a');
  assert.equal((await f.get())?.remainingSeconds,1);
  f.setClock(f.clock()+1_700);assert.equal(await f.get(),null);
  await writeFile(join(f.dir,'pointer.json'),'{"version":1,"watermark":2,"current":{"directory":"../a"}}');
  assert.equal(await f.get(),null);await unlink(join(f.dir,'pointer.json')); assert.equal(await f.get(),null);
});
test('no post-lease serving/revalidation; first request reads a full immutable bundle',async t=>{
  const f=await fixture(t);await f.set(f.receipt(1,f.clock()+10_500));await f.publish('a');
  const r=await preparedSitemapResponse(f.dir,f.scope,'events',{'Content-Type':'application/xml; charset=utf-8'},300);
  assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'application/xml; charset=utf-8');
  assert.match(r.headers.get('cache-control')??'',/^public, s-maxage=(?:[1-9]|10), must-revalidate$/);
  assert.equal(await r.text(),xml('a'));
  assert.equal(await readPreparedSitemap(f.dir,'wrong-scope','events'),null);
});
test('rejects malformed and expired XML before acquiring a visible pointer',async t=>{
  const f=await fixture(t);await f.set(f.receipt(1));
  await assert.rejects(f.publish('a',async()=>({events:'broken'})),/Malformed/);
  await assert.rejects(f.publish('a',async()=>{f.setClock(f.clock()+160_000);return {events:xml('a')};}),/expired/);
  assert.equal(await f.get(),null);
});
