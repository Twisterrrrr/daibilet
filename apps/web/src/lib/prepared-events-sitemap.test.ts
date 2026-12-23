import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile, unlink, mkdir, utimes, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { buildPreparedEventsSitemap, preparedSitemapResponse, readPreparedSitemap,
  rollbackPreparedEventsSitemap, acceptPreparedEventsSitemapBundle, inspectPreparedEventsSitemapLease, renewPreparedEventsSitemap, type SitemapReceipt } from './prepared-events-sitemap';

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
  return {dir,scope,receipt,receiptFile,set,publish,get,pointer,receiptPin:()=>receiptSha256,setClock:(n:number)=>{now=n},clock:()=>now};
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

test('lease renewal publishes fresh independent receipt ahead of expiry and keeps valid reserve', async t => {
  const f=await fixture(t);
  await f.set(f.receipt(1,f.clock()+1_200_000)); await f.publish('old');
  const renew = (tag:string, build=async()=>({events:xml(tag)})) =>
    renewPreparedEventsSitemap({dir:f.dir,scope:f.scope,receiptFile:f.receiptFile,
      receiptSha256:f.receiptPin(),clock:f.clock,build});
  assert.equal(await renew('ignored'),null);
  assert.equal((await inspectPreparedEventsSitemapLease(f.dir,f.scope,900,f.clock)).severity,'ok');
  await f.set(f.receipt(2,f.clock()+1_500_000));
  await assert.rejects(renew('failed',async()=>{throw Error('publisher unavailable')}),/publisher unavailable/);
  assert.equal((await f.get())?.xml.toString(),xml('old'));
  await renew('new');
  assert.equal((await f.get())?.xml.toString(),xml('new'));
  const p=await f.pointer();
  assert.equal(p.previous.sequence,1);
  await writeFile(join(f.dir,p.current.directory,'events.xml'),xml('bad'));
  const fallback=await inspectPreparedEventsSitemapLease(f.dir,f.scope,900,f.clock);
  assert.equal(fallback.role,'previous'); assert.equal(fallback.severity,'warning');
  assert.equal((await f.get())?.xml.toString(),xml('old'));
  f.setClock(f.clock()+1_200_001);
  assert.equal(await f.get(),null);
  assert.equal((await inspectPreparedEventsSitemapLease(f.dir,f.scope,900,f.clock)).severity,'critical');
  await f.set(f.receipt(3,f.clock()+1_500_000)); await renew('recovered');
  assert.equal((await f.get())?.xml.toString(),xml('recovered'));
  assert.equal((await f.pointer()).previous,null);
});
test('warn before expiry; never activate renewal with insufficient duration or stale receipt',async t=>{
  const f=await fixture(t);await f.set(f.receipt(1,f.clock()+900_000));await f.publish('old');
  const report=await inspectPreparedEventsSitemapLease(f.dir,f.scope,900,f.clock);
  assert.equal(report.severity,'warning');assert.equal(report.remainingSeconds,900);
  const renew = (build:()=>Promise<{events:string}>) =>
    renewPreparedEventsSitemap({dir:f.dir,scope:f.scope,receiptFile:f.receiptFile,
      receiptSha256:f.receiptPin(),clock:f.clock,build});
  const old=await f.pointer();
  await f.set(f.receipt(2,f.clock()+899_000));
  await assert.rejects(renew(async()=>({events:xml('short')})),/insufficient remaining lease/);
  await f.set(f.receipt(2,f.clock()+1_000_000));
  await assert.rejects(renew(async()=>{f.setClock(f.clock()+150_000);return {events:xml('slow')};}),/insufficient remaining lease/);
  assert.deepEqual(await f.pointer(),old);
  f.setClock(f.clock()+900_000);
  await assert.rejects(renew(async()=>({events:xml('expired')})),/expired/);
  assert.equal(await f.get(),null);
});

test('receiver validates pinned bytes, preserves reserve, rejects duplicate/concurrent publication',async t=>{
 const dest=await fixture(t);const src=await fixture(t);
 const clock=dest.clock;
 await dest.set(dest.receipt(1,clock()+1_200_000));await dest.publish('old');
 await src.set(src.receipt(2,clock()+1_800_000));await src.publish('new');
 const p=await src.pointer();
 const receive=(pin=p.current.manifestSha256)=>acceptPreparedEventsSitemapBundle({dir:dest.dir,sourceDir:src.dir,scope:dest.scope,
   manifestSha256:pin,clock});
 await assert.rejects(receive('f'.repeat(64)),/Untrusted/);
 assert.equal((await dest.get())?.xml.toString(),xml('old'));
 const attempts=await Promise.allSettled([receive(),receive()]);
 assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(attempts.filter(x=>x.status==='rejected').length,1);
 assert.equal((await dest.get())?.xml.toString(),xml('new'));
 const selected=await dest.pointer();assert.equal(selected.previous.sequence,1);
 await assert.rejects(receive(),/not newer/);
 await writeFile(join(dest.dir,selected.current.directory,'events.xml'),xml('corrupt'));
 assert.equal((await dest.get())?.xml.toString(),xml('old'));
 await writeFile(join(dest.dir,selected.previous.directory,'manifest.json'),'{}');
 assert.equal(await dest.get(),null);
});
test('missed cycle expiry, invalid transfer and subsequent fresh generation recover',async t=>{
 const dest=await fixture(t);const src=await fixture(t);
 const clock=dest.clock;
 await dest.set(dest.receipt(1,clock()+1_000_000));await dest.publish('old');
 dest.setClock(clock()+1_000_001);
 assert.equal((await inspectPreparedEventsSitemapLease(dest.dir,dest.scope,900,clock)).severity,'critical');
 assert.equal(await dest.get(),null);
 src.setClock(clock());await src.set(src.receipt(2,clock()+1_500_000));await src.publish('candidate');
 let p=await src.pointer();
 const receive=()=>acceptPreparedEventsSitemapBundle({dir:dest.dir,sourceDir:src.dir,scope:dest.scope,manifestSha256:p.current.manifestSha256,clock});
 await writeFile(join(src.dir,p.current.directory,'events.xml'),xml('truncated'));
 await assert.rejects(receive(),/digest mismatch/);
 assert.equal(await dest.get(),null);assert.equal((await dest.pointer()).watermark,1);
 await src.set(src.receipt(3,clock()+1_500_000));await src.publish('healed');p=await src.pointer();
 await receive();assert.equal((await dest.get())?.xml.toString(),xml('healed'));
 assert.equal((await dest.pointer()).previous,null);
});

test('publisher lock warning preserves valid generation and expired rollback is refused',async t=>{
 const f=await fixture(t);await f.set(f.receipt(1,f.clock()+1_200_000));await f.publish('first');
 await f.set(f.receipt(2,f.clock()+2_400_000));await f.publish('second');
 const lock=join(f.dir,'publisher.lock');await mkdir(lock);
 await utimes(lock,new Date(f.clock()-360000),new Date(f.clock()-360000));
 const report=await inspectPreparedEventsSitemapLease(f.dir,f.scope,900,f.clock);
 assert.equal(report.lockPresent,true);assert((report.lockAgeSeconds??0)>=359);assert.equal(report.severity,'warning');
 assert.equal((await f.get())?.xml.toString(),xml('second'));
 await assert.rejects(f.publish('locked'));
 await rmdir(lock);
 f.setClock(f.clock()+1_300_000);
 await assert.rejects(rollbackPreparedEventsSitemap(f.dir,f.scope,f.clock));
 assert.equal((await f.get())?.xml.toString(),xml('second'));
});
test('concurrent build/renew cannot displace generation before complete pointer swap',async t=>{
 const f=await fixture(t);await f.set(f.receipt(1,f.clock()+1_500_000));await f.publish('old');
 await f.set(f.receipt(2,f.clock()+1_800_000));
 let enter!:()=>void, release!:()=>void;
 const entered=new Promise<void>(resolve=>enter=resolve), gate=new Promise<void>(resolve=>release=resolve);
 const building=f.publish('new',async()=>{enter();await gate;return {events:xml('new')};});
 await entered;
 const prior=await f.get();assert.equal(prior?.xml.toString(),xml('old'));
 const renew=renewPreparedEventsSitemap({dir:f.dir,scope:f.scope,receiptFile:f.receiptFile,receiptSha256:f.receiptPin(),clock:f.clock,build:async()=>({events:xml('other')})});
 await assert.rejects(renew);
 // Restart-equivalent reader: fresh read uses only immutable bundle files, never publisher memory or API.
 assert.equal((await readPreparedSitemap(f.dir,f.scope,'events',f.clock))?.xml.toString(),xml('old'));
 release();await building;assert.equal((await readPreparedSitemap(f.dir,f.scope,'events',f.clock))?.xml.toString(),xml('new'));
 f.setClock(f.clock()+3*3600000);
 assert.equal(await f.get(),null);assert.equal((await inspectPreparedEventsSitemapLease(f.dir,f.scope,900,f.clock)).severity,'critical');
 await f.set(f.receipt(3,f.clock()+1_800_000));await f.publish('after-hours');
 assert.equal((await f.get())?.xml.toString(),xml('after-hours'));
});
