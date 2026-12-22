import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {inspectLease,findingsFor,systemdTime,scanSitemapLines,passiveSitemap5xx,runObserver,makeTelegramSender} from './prepared-events-sitemap-alert.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const now=Date.parse('2026-12-22T07:12:00Z'),MIN=60000;
const fmt=n=>new Date(n).toISOString().replace('T',' ').replace('.000Z',' UTC');
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'events-alert-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const bundle=join(dir,'bundle');mkdirSync(bundle);
 const put=(seq,expiry)=>{
  const directory='events-'+seq;const d=join(bundle,directory);mkdirSync(d);
  const xml=Buffer.from('<xml>fixture</xml>');
  const m=Buffer.from(JSON.stringify({version:1,scope:'fixture',sequence:seq,validFrom:now-10*MIN,validUntil:expiry,revisions:{r2:'a'.repeat(64),freshness:'b'.repeat(64),eventPage:'c'.repeat(64),calendar:'d'.repeat(64)},counts:{catalogItems:1,freshness:1,eventPages:1},xml:{events:{sha256:sha(xml),bytes:xml.length}}}));
  writeFileSync(join(d,'events.xml'),xml);writeFileSync(join(d,'manifest.json'),m);return {sequence:seq,directory,manifestSha256:sha(m)};
 };
 const pointer=(current,previous=null)=>writeFileSync(join(bundle,'pointer.json'),JSON.stringify({version:1,watermark:current.sequence,current,previous}));
 return {dir,bundle,put,pointer,state:join(dir,'state.json')};
}
const healthyCycle=()=>({service:{ActiveState:'inactive',Result:'success',ExecMainStatus:'0',ExecMainStartTimestamp:fmt(now-10*MIN),ExecMainExitTimestamp:fmt(now-9*MIN)},timer:{ActiveState:'active',UnitFileState:'enabled',LastTriggerUSec:fmt(now-10*MIN)}});
test('lease verified, <=15min, corrupt current fallback, both expired',t=>{
 const f=fixture(t),old=f.put(1,now+10*MIN),current=f.put(2,now+30*MIN);f.pointer(current,old);
 assert.equal(inspectLease(f.bundle,'fixture',now).role,'current');
 assert.equal(findingsFor(inspectLease(f.bundle,'fixture',now+15*MIN),healthyCycle(),null,now+15*MIN).lease.severity,'warning');
 writeFileSync(join(f.bundle,current.directory,'events.xml'),'tamper');
 assert.equal(inspectLease(f.bundle,'fixture',now).role,'previous');
 assert.equal(findingsFor(inspectLease(f.bundle,'fixture',now),healthyCycle(),null,now).lease.severity,'warning');
 assert.equal(findingsFor(inspectLease(f.bundle,'fixture',now+31*MIN),healthyCycle(),null,now+31*MIN).lease.severity,'critical');
});
test('stale lock and cycle failure or missed cycle detected, normal cycle quiet',t=>{
 const f=fixture(t);f.pointer(f.put(1,now+45*MIN));mkdirSync(join(f.bundle,'publisher.lock'));utimesSync(join(f.bundle,'publisher.lock'),new Date(now-6*MIN),new Date(now-6*MIN));
 const l=inspectLease(f.bundle,'fixture',now),c=healthyCycle();
 assert.equal(findingsFor(l,c,null,now).publisher_lock.severity,'warning');
 assert.equal(findingsFor(l,c,null,now).cycle,undefined);
 c.service.Result='exit-code';c.service.ExecMainStatus='1';
 assert.equal(findingsFor(l,c,null,now).cycle.severity,'critical');
 const stale=healthyCycle();stale.timer.LastTriggerUSec=fmt(now-30*MIN);
 assert.equal(findingsFor(l,stale,null,now).cycle.severity,'critical');
 const disabled=healthyCycle();disabled.timer.ActiveState='inactive';
 assert.equal(findingsFor(l,disabled,null,now).cycle.severity,'critical');
 assert.equal(systemdTime('Tue 2026-12-22 07:02:03 UTC'),Date.parse('2026-12-22T07:02:03Z'));
});
test('passive log path only; no query, agent, IP or unrelated status in output',t=>{
 const f=fixture(t),log=join(f.dir,'access.log');
 const old='secretIP - - [22/Dec/2026:07:00:00 +0000] "GET /sitemaps/events.xml?secret=PII HTTP/1.1" 200 2 "private" "secret-agent"';
 const newLine=old.replace('07:00:00','07:10:00').replace(' 200 ',' 503 ');
 const other=newLine.replace('/sitemaps/events.xml','/events/private');
 writeFileSync(log,[old,newLine,other].join('\n')+'\n');
 const x=passiveSitemap5xx(log,now);
 assert.deepEqual(x,{count:1,statuses:{503:1},covered:true});
 assert(!JSON.stringify(x).includes('secret'));
 assert.equal(scanSitemapLines([newLine],now-5*MIN,now).count,1);
});
test('durable dedupe, escalation/recovery, failed delivery retries identical incident IDs',async t=>{
 const f=fixture(t);const messages=[];
 const run=(findings,n=now,send=async text=>{messages.push(text)})=>runObserver({stateFile:f.state,findings,now:n,send});
 const fail={lease:{severity:'warning',summary:'Lease warning'}};
 await assert.rejects(run(fail,now,async text=>{messages.push(text);throw Error('delivery failed')}));
 assert.equal(JSON.parse(readFileSync(f.state)).queue.length,1);
 await run(fail,now+MIN);assert.equal(messages[0],messages[1]);
 await run(fail,now+2*MIN);assert.equal(messages.length,2);
 await run({lease:{severity:'critical',summary:'No generation'}},now+3*MIN);assert.equal(messages.length,3);
 await run({lease:null},now+4*MIN);assert.equal(messages.length,3);
 await run({},now+5*MIN);assert.match(messages[3],/RECOVERY/);
 await run({},now+6*MIN);assert.equal(messages.length,4);
 await run(fail,now+7*MIN);assert.notEqual(messages[4],messages[0]);
});
test('Telegram mock validates HTTP and body, strips transport error details; no live fetch',async()=>{
 let count=0;const sender=makeTelegramSender('123:fixture','-123',async(url,opt)=>{
  count++;assert.equal(url,'https://api.telegram.org/bot123:fixture/sendMessage');assert.deepEqual(JSON.parse(opt.body),{chat_id:'-123',text:'fixture'});
  return {ok:true,json:async()=>({ok:true,result:{message_id:1}})};
 });await sender('fixture');assert.equal(count,1);
 for(const f of [async()=>({ok:false}),async()=>({ok:true,json:async()=>({ok:false})}),async()=>{throw Error('credential 123:fixture')}])
  await assert.rejects(makeTelegramSender('123:fixture','-123',f)('fixture'),{message:'telegram_delivery_failed'});
});

test('rollback pointer with newer previous and retained watermark is valid',t=>{
 const f=fixture(t),old=f.put(1,now+20*MIN),newer=f.put(2,now+40*MIN);
 writeFileSync(join(f.bundle,'pointer.json'),JSON.stringify({version:1,watermark:2,current:old,previous:newer}));
 const l=inspectLease(f.bundle,'fixture',now);assert.equal(l.role,'current');assert.equal(l.selected,1);assert.equal(l.previous,2);
});
test('successful systemd cycle without fresh generation is flagged',t=>{
 const f=fixture(t);f.pointer(f.put(1,now+45*MIN));
 const l=inspectLease(f.bundle,'fixture',now);l.validFrom=now-20*MIN;
 assert.match(findingsFor(l,healthyCycle(),null,now).cycle.summary,/generation age/);
});

test('inspect-only CLI no credential/state access, missing pointer reports critical',t=>{
 const f=fixture(t),script=fileURLToPath(new URL('./prepared-events-sitemap-alert.mjs',import.meta.url));
 const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,DAIBILET_PREPARED_EVENTS_SITEMAP_DIR:join(f.dir,'missing'),DAIBILET_PREPARED_EVENTS_SITEMAP_SCOPE:'fixture'};
 const r=spawnSync(process.execPath,[script,'--inspect-only'],{env,encoding:'utf8',timeout:10000});
 assert.equal(r.status,0,r.stderr);const report=JSON.parse(r.stdout);
 assert.equal(report.event,'prepared_events_sitemap_alert_inspect_only');assert.equal(report.findings.lease.severity,'critical');
});
test('full retry backlog drains before new transitions',async t=>{
 const f=fixture(t),queue=Array.from({length:191},(_,i)=>({id:'lease-'+i+'/warning',signal:'lease',kind:'warning',summary:'prior',at:now}));
 writeFileSync(f.state,JSON.stringify({version:1,active:{},queue}));
 const sent=[];const res=await runObserver({stateFile:f.state,findings:{cycle:{severity:'critical',summary:'cycle failed'}},now,send:async text=>sent.push(text)});
 assert.equal(sent.length,1);assert.equal(res.sent,10);assert.equal(res.pending,182);
 const state=JSON.parse(readFileSync(f.state));assert.equal(state.queue.at(-1).signal,'cycle');
});

test('disabling optional passive scan does not report bogus log recovery',t=>{
 const f=fixture(t);f.pointer(f.put(1,now+45*MIN));
 const findings=findingsFor(inspectLease(f.bundle,'fixture',now),healthyCycle(),null,now);
 assert.equal(findings.sitemap_5xx,null);assert.equal(findings.passive_log,null);
});
