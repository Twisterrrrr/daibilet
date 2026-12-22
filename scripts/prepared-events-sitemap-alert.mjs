#!/usr/bin/env node
// Standalone observer: no source/API requests, publisher lock acquisition, or pointer writes.
import {openSync,closeSync,readSync,fstatSync,lstatSync,writeFileSync,renameSync,fsyncSync,constants,realpathSync} from 'node:fs';
import {join,dirname,isAbsolute,relative,sep,resolve} from 'node:path';
import {parseEnv} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const MINUTE=60_000, MAX_XML=8*1024*1024, MAX_LOG=2*1024*1024;
const digest=/^[a-f0-9]{64}$/, identifier=/^[a-zA-Z0-9_-]{1,96}$/;
const sha=b=>createHash('sha256').update(b).digest('hex');
const int=v=>Number.isSafeInteger(v)&&v>=0;
const require=(ok,label)=>{if(!ok)throw Error(label);};
const code=(error)=>error?.code;
function bounded(path,cap){
 const f=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
 try {
  const s=fstatSync(f);require(s.isFile()&&s.size>0&&s.size<=cap,'invalid_file');
  const b=Buffer.alloc(s.size);require(readSync(f,b,0,b.length,0)===b.length,'short_file');return b;
 }finally{closeSync(f);}
}
const parse=(path,cap=8192)=>JSON.parse(bounded(path,cap).toString('utf8'));
function refValid(r){return r&&int(r.sequence)&&identifier.test(r.directory)&&r.directory.startsWith('events-')&&digest.test(r.manifestSha256);}
const invalidRead=(e,labels)=>e instanceof SyntaxError||['ENOENT','ENOTDIR','ELOOP'].includes(code(e))||labels.includes(e?.message);
function candidate(dir,scope,ref,now){
 try {
  require(refValid(ref),'invalid_ref');
  const d=join(dir,ref.directory);require(lstatSync(d).isDirectory(),'invalid_generation_directory');
  const mb=bounded(join(d,'manifest.json'),8192);require(sha(mb)===ref.manifestSha256,'manifest_digest');
  const m=JSON.parse(mb.toString('utf8'));require(m&&typeof m==='object','ineligible_manifest');const x=m.xml?.events;
  require(m.version===1&&m.scope===scope&&m.sequence===ref.sequence&&int(m.validFrom)&&int(m.validUntil)&&m.validFrom<=now&&m.validUntil>now
    &&m.validUntil>m.validFrom&&m.revisions&&Object.keys(m.revisions).length===4&&['r2','freshness','eventPage','calendar'].every(k=>digest.test(m.revisions[k]))
    &&m.counts&&Object.keys(m.counts).length===3&&['catalogItems','freshness','eventPages'].every(k=>int(m.counts[k]))&&x&&digest.test(x.sha256)&&int(x.bytes)&&x.bytes>0&&x.bytes<=MAX_XML,'ineligible_manifest');
  const xml=bounded(join(d,'events.xml'),MAX_XML);require(xml.length===x.bytes&&sha(xml)===x.sha256,'xml_digest');
  return {status:'eligible',value:{sequence:m.sequence,validFrom:m.validFrom,remainingSeconds:Math.floor((m.validUntil-now)/1000)}};
 }catch(e){
  // Definite absence/digest/schema/lease failure is invalid; permissions, I/O,
  // short/incomplete reads and other inability to inspect are UNKNOWN.
  return {status:invalidRead(e,['invalid_ref','invalid_generation_directory','invalid_file','manifest_digest','ineligible_manifest','xml_digest'])?'invalid':'unknown',value:null};
 }
}
export function inspectLease(dir,scope,now=Date.now()){
 require(isAbsolute(dir)&&identifier.test(scope),'observer_config');
 let lockPresent=false,lockAgeSeconds=null,lockUnknown=false;
 let directoryObserved=false;
 try {require(lstatSync(dir).isDirectory(),'bundle_directory_missing');directoryObserved=true;
  const s=lstatSync(join(dir,'publisher.lock'));lockPresent=true;lockAgeSeconds=Math.max(0,Math.floor((now-s.mtimeMs)/1000));}
 catch(e){if(!directoryObserved||code(e)!=='ENOENT')lockUnknown=true;else {try{require(lstatSync(dir).isDirectory(),'bundle_directory_missing');}catch{lockUnknown=true;directoryObserved=false;}}}
 let current=null,previous=null,role=null,selected=null,watermark=null,leaseInspection='unknown';
 if(directoryObserved){
  try {
   const path=join(dir,'pointer.json'),raw=bounded(path,8192),p=JSON.parse(raw.toString('utf8'));
   require(p&&p.version===1&&int(p.watermark)&&refValid(p.current)&&p.watermark>=p.current.sequence
    &&(p.previous===null||refValid(p.previous)&&p.previous.sequence<=p.watermark&&p.previous.sequence!==p.current.sequence&&p.previous.directory!==p.current.directory),'invalid_pointer');
   watermark=p.watermark;
   const a=candidate(dir,scope,p.current,now),b=p.previous?candidate(dir,scope,p.previous,now):{status:'invalid',value:null};
   // A change during observation means no coherent verdict; the next poll
   // observes the new pointer. Never infer recovery from mixed generations.
   let stable=false;try{stable=raw.equals(bounded(path,8192));}catch{/* pointer changed/unreadable during observation */}
   if(stable){
    current=a.value;previous=b.value;
    if(a.status==='eligible'){selected=current;role='current';leaseInspection='confirmed';}
    else if(a.status==='invalid'&&b.status==='eligible'){selected=previous;role='previous';leaseInspection='confirmed';}
    else if(a.status==='invalid'&&b.status==='invalid')leaseInspection='confirmed';
   }
  }catch(e){if(invalidRead(e,['invalid_file','invalid_pointer']))leaseInspection='confirmed';}
 }
 return {leaseInspection,watermark,current:current?.sequence??null,previous:previous?.sequence??null,selected:selected?.sequence??null,role,validFrom:selected?.validFrom??null,remainingSeconds:selected?.remainingSeconds??0,lockPresent,lockAgeSeconds,lockUnknown};
}
export function parseSystemctl(text){return Object.fromEntries(text.trim().split('\n').filter(x=>x.includes('=')).map(x=>[x.slice(0,x.indexOf('=')),x.slice(x.indexOf('=')+1)]));}
export function systemdTime(value){
 // Explicit UTC requested from systemctl. Unknown locale/zone is not success.
 const m=/^(?:[A-Za-z]{3} )?(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.\d+)? UTC$/.exec(value??'');
 return m?Date.parse(m[1]+'T'+m[2]+'Z'):null;
}
function show(unit,properties){
 require(/^[a-zA-Z0-9_.@-]{1,120}\.(service|timer)$/.test(unit),'invalid_unit');
 const r=spawnSync('systemctl',['show',unit,...properties.flatMap(x=>['-p',x])],{encoding:'utf8',maxBuffer:32768,timeout:3000,env:{PATH:process.env.PATH,TZ:'UTC',LC_ALL:'C',SYSTEMD_COLORS:'0'}});
 if(r.error||r.status!==0)throw Error('systemd_read_failed');
 return parseSystemctl(r.stdout);
}
export function observeCycle(service,timer){
 try {
  const s=show(service,['ActiveState','SubState','Result','ExecMainStatus','ExecMainStartTimestamp','ExecMainExitTimestamp']);
  const t=show(timer,['ActiveState','SubState','UnitFileState','LastTriggerUSec']);
  return {service:s,timer:t};
 }catch{return null;}
}
function timestamp(value){
 const m=/^(\d\d)\/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\/(\d{4}):(\d\d:\d\d:\d\d) ([+-]\d{4})$/.exec(value);
 if(!m)return null;
 const month=String(['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].indexOf(m[2])+1).padStart(2,'0');
 const d=Date.parse(m[3]+'-'+month+'-'+m[1]+'T'+m[4]+m[5].slice(0,3)+':'+m[5].slice(3));return Number.isFinite(d)?d:null;
}
export function scanSitemapLines(lines,since,until){
 let oldest=null,count=0;
 const statuses={};
 for(const line of lines){
  const m=/\[([^\]]+)\]\s+"\S+\s+([^"\s]+)[^"]*"\s+(\d{3})\s/.exec(line);
  if(!m)continue;const at=timestamp(m[1]);if(at===null)continue;
  oldest=oldest===null?at:Math.min(oldest,at);
  const path=m[2].split(/[?#]/,1)[0],status=Number(m[3]);
  if(at>=since&&at<until&&status>=500&&status<600&&(path==='/sitemaps/events.xml'||path==='/sitemaps/events')){
   count++;statuses[status]=(statuses[status]??0)+1;
  }
 }
 return {oldest,count,statuses};
}
function tail(path){
 const f=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
 try{
  const s=fstatSync(f);require(s.isFile(),'log_invalid');
  const n=Math.min(s.size,MAX_LOG),b=Buffer.alloc(n);
  if(n)require(readSync(f,b,0,n,s.size-n)===n,'log_short');
  const lines=b.toString('utf8').split('\n');if(s.size>n)lines.shift();
  // Ignore trailing incomplete line from an active writer.
  if(lines.at(-1))lines.pop();
  return {lines,complete:s.size<=n};
 }finally{closeSync(f);}
}
export function passiveSitemap5xx(log,now=Date.now()){
 const until=Math.floor(now/1000)*1000-MINUTE,since=until-10*MINUTE;
 let count=0,statuses={},covered=false,readable=true;
 for(const path of [log,log+'.1']){
  try{
   const t=tail(path),r=scanSitemapLines(t.lines,since,until);
   count+=r.count;for(const [k,v] of Object.entries(r.statuses))statuses[k]=(statuses[k]??0)+v;
   if(r.oldest!==null&&r.oldest<=since)covered=true;
   if(covered)break;
  }catch(e){if(path===log||code(e)!=='ENOENT')readable=false;}
 }
 return {count,statuses,covered:covered&&readable};
}
const finding=(severity,summary)=>({severity,summary});
export const HEALTHY='healthy';
export function findingsFor(lease,cycle,passive,now,intervalMinutes=10){
 // Tri-state primary signals: finding = confirmed problem, HEALTHY = positive
 // recovery evidence, null/missing = unknown (preserve incident ID/severity).
 // Observation-quality warnings are separate; they cannot escalate primary signals.
 const out={lease:null,publisher_lock:null,cycle:null,sitemap_5xx:null,passive_log:null,observation:null};
 const unknown=[];
 if(lease?.leaseInspection!=='confirmed')unknown.push('lease');
 else if(lease.selected===null)
  out.lease=finding('critical','No valid Events XML generation; fail-closed expected');
 else if(!int(lease.selected)||!['current','previous'].includes(lease.role)||!int(lease.remainingSeconds)||lease.remainingSeconds<=0||!int(lease.validFrom)||lease.validFrom>now)
  unknown.push('lease');
 else if(lease.role==='previous')out.lease=finding('warning','Current invalid; serving verified previous (>0 lease)');
 else if(lease.remainingSeconds<=900)out.lease=finding('warning','Events XML lease <=15 min; remaining '+lease.remainingSeconds+'s');
 else out.lease=HEALTHY;
 if(lease?.lockUnknown!==false||typeof lease?.lockPresent!=='boolean'||lease.lockPresent&&!int(lease.lockAgeSeconds))
  unknown.push('publisher_lock');
 else if(lease.lockPresent&&lease.lockAgeSeconds>=300)
  out.publisher_lock=finding('warning','Publisher lock >=5 min; age '+lease.lockAgeSeconds+'s');
 else out.publisher_lock=HEALTHY;
 if(!cycle?.service||!cycle?.timer)unknown.push('cycle');
 else {
  const s=cycle.service,t=cycle.timer,trigger=systemdTime(t.LastTriggerUSec),exit=systemdTime(s.ExecMainExitTimestamp),start=systemdTime(s.ExecMainStartTimestamp);
  const running=s.ActiveState==='activating'||s.ActiveState==='active'&&s.SubState==='running';
  const activeStates=['active','reloading','inactive','failed','activating','deactivating','maintenance','refreshing'];
  const unitStates=['enabled','enabled-runtime','linked','linked-runtime','alias','masked','masked-runtime','static','disabled','indirect','generated','transient'];
  const failResults=['resources','protocol','timeout','exit-code','signal','core-dump','watchdog','start-limit-hit','oom-kill','skipped','assert','condition'];
  const statusKnown=/^\d{1,3}$/.test(s.ExecMainStatus??'')&&Number(s.ExecMainStatus)<=255;
  if(!activeStates.includes(t.ActiveState)||!unitStates.includes(t.UnitFileState)||!activeStates.includes(s.ActiveState))unknown.push('cycle');
  else if(['inactive','failed','deactivating'].includes(t.ActiveState)||!['enabled','enabled-runtime'].includes(t.UnitFileState))
   out.cycle=finding('critical','Cycle timer not active/enabled');
  else if(t.ActiveState!=='active')unknown.push('cycle');
  else if(!running&&(s.ActiveState==='failed'||failResults.includes(s.Result)||statusKnown&&s.ExecMainStatus!=='0'))
   out.cycle=finding('critical','Cycle failed');
  else if(running&&start&&now-start>5*MINUTE)
   out.cycle=finding('critical','Cycle running >5 min');
  else if(!trigger||!start||!exit&&!running||trigger>now+MINUTE||start>now+MINUTE||exit!==null&&exit>now+MINUTE||
    !running&&(exit<start||trigger>exit+MINUTE||s.Result!=='success'||s.ExecMainStatus!=='0'))
   unknown.push('cycle');
  else {
   const lag=now-(running?trigger:Math.min(trigger,exit));
   if(lag>(intervalMinutes+15)*MINUTE)out.cycle=finding('critical','Cycle overdue >'+(intervalMinutes+15)+' min');
   else if(lag>(intervalMinutes+5)*MINUTE)out.cycle=finding('warning','Cycle overdue >'+(intervalMinutes+5)+' min');
   else if(lease?.leaseInspection==='confirmed'&&lease.role==='current'&&int(lease.validFrom)&&now-lease.validFrom>(intervalMinutes+5)*MINUTE)
    out.cycle=finding('warning','Cycle reports success but generation age >'+(intervalMinutes+5)+' min');
   else if(!running&&lease?.leaseInspection==='confirmed'&&lease.role==='current'&&int(lease.selected)&&int(lease.remainingSeconds)&&lease.remainingSeconds>0&&int(lease.validFrom)&&
    ['inactive','active'].includes(s.ActiveState))out.cycle=HEALTHY;
   // Running or success without verified current generation is not positive recovery.
  }
 }
 out.observation=unknown.length?finding('warning','Observer unable to verify: '+unknown.join(', ')):HEALTHY;
 if(passive){
  if(int(passive.count)&&passive.count>0)out.sitemap_5xx=finding('critical','Events sitemap 5xx in passive 10min window: '+passive.count);
  else if(passive.count===0&&passive.covered===true)out.sitemap_5xx=HEALTHY;
  if(!int(passive.count)||passive.covered!==true)out.passive_log=finding('warning','Passive nginx log window incomplete; 5xx absence unverified');
  else out.passive_log=HEALTHY;
 }
 return out;
}
const initial=()=>({version:1,active:{},queue:[]});
const signalNames=new Set(['lease','publisher_lock','cycle','sitemap_5xx','passive_log','observation']);
const level={warning:1,critical:2};
function nextEvent(name,incident,kind,summary,now){return {id:incident.id+'/'+kind,signal:name,kind,summary,at:now};}
export function validateState(state){
 require(state.version===1&&state.active&&typeof state.active==='object'&&!Array.isArray(state.active)&&Array.isArray(state.queue)&&state.queue.length<=200
  &&Object.entries(state.active).every(([k,v])=>signalNames.has(k)&&v&&/^[a-z0-9_-]+$/.test(v.id)&&level[v.severity]&&int(v.since))
  &&state.queue.every(v=>v&&signalNames.has(v.signal)&&/^[a-z0-9_/-]+$/.test(v.id)&&['warning','critical','recovery'].includes(v.kind)&&typeof v.summary==='string'&&v.summary.length<=200&&int(v.at)), 'observer_state_invalid');
 return state;
}
export function updateIncidents(state,findings,now){
 validateState(state);
 require(findings&&typeof findings==='object','observer_findings_invalid');
 for(const name of signalNames){
  const f=findings[name],old=state.active[name];
  if(f==null)continue;
  if(f===HEALTHY){
   if(old){state.queue.push(nextEvent(name,old,'recovery','Recovered: '+name,now));delete state.active[name];}
   continue;
  }
  require(typeof f==='object'&&Object.hasOwn(level,f.severity)&&typeof f.summary==='string'&&f.summary.length<=200,'observer_finding_invalid');
  if(f&&!old){
   const incident={id:name+'-'+now+'-'+randomUUID().slice(0,8),severity:f.severity,since:now};
   state.active[name]=incident;state.queue.push(nextEvent(name,incident,f.severity,f.summary,now));
  }else if(f&&old&&level[f.severity]>level[old.severity]){
   old.severity=f.severity;state.queue.push(nextEvent(name,old,f.severity,f.summary,now));
  }
 }
 require(state.queue.length<=200,'observer_outbox_full');return state;
}
function readState(file){
 try {const s=lstatSync(file);require(s.isFile(),'observer_state_invalid');return parse(file,256*1024);}
 catch(e){if(code(e)==='ENOENT')return initial();throw Error('observer_state_invalid');}
}
function persist(file,state){
 const tmp=file+'.'+randomUUID()+'.tmp', fd=openSync(tmp,'wx',0o600);
 try{writeFileSync(fd,JSON.stringify(state));fsyncSync(fd);}finally{closeSync(fd);}
 renameSync(tmp,file);
 // Directory fsync where supported; Windows fixture cannot open directories this way.
 if(process.platform!=='win32'){const d=openSync(dirname(file),'r');try{fsyncSync(d);}finally{closeSync(d);}}
}
export function makeTelegramSender(token,chatId,fetchImpl=fetch){
 require(typeof token==='string'&&/^[0-9]+:[A-Za-z0-9_-]+$/.test(token)&&typeof chatId==='string'&&/^-?[0-9]+$/.test(chatId),'telegram_config');
 return async text=>{
  try{
   const response=await fetchImpl('https://api.telegram.org/bot'+token+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:chatId,text}),signal:AbortSignal.timeout(10000)});
   if(!response.ok)throw Error('response');
   const body=await response.json();
   if(body?.ok!==true||!int(body?.result?.message_id))throw Error('response');
  }catch{throw Error('telegram_delivery_failed');}
 };
}
async function flush(state,stateFile,send){
 if(!state.queue.length)return 0;
 const batch=state.queue.slice(0,10);
 const text='Daibilet Events sitemap monitor\n'+batch.map(e=>e.kind.toUpperCase()+' '+e.summary+' ['+e.id+']').join('\n');
 require(Buffer.byteLength(text)<=3900,'observer_message_cap');
 await send(text);
 state.queue.splice(0,batch.length);persist(stateFile,state);
 return batch.length;
}
export async function runObserver({stateFile,findings,now=Date.now(),send}){
 require(isAbsolute(stateFile),'state_path');
 // systemd ExecStart uses OS flock; automatic lock release on crash.
 const state=validateState(readState(stateFile));
 // If prolonged failed delivery fills the bounded queue, drain one batch FIRST.
 // Otherwise new transitions would prevent retries forever after recovery.
 const drained=state.queue.length>190?await flush(state,stateFile,send):0;
 updateIncidents(state,findings,now);
 persist(stateFile,state); // pending durable BEFORE any send
 const sent=drained||await flush(state,stateFile,send);
 return {pending:state.queue.length,active:Object.keys(state.active).length,sent};
}
export async function main(){
 const e=process.env;
 const inspectOnly=process.argv.slice(2).includes('--inspect-only');
 require(inspectOnly||e.DAIBILET_SITEMAP_ALERT_ENABLED==='1','explicit_observer_opt_in');
 const dir=e.DAIBILET_PREPARED_EVENTS_SITEMAP_DIR,scope=e.DAIBILET_PREPARED_EVENTS_SITEMAP_SCOPE,stateFile=e.DAIBILET_SITEMAP_ALERT_STATE;
 require(dir&&scope&&isAbsolute(dir),'observer_config');
 if(!inspectOnly){
  require(stateFile&&isAbsolute(stateFile),'state_path');
  const stateParent=realpathSync(dirname(stateFile));
  let bundle;try{bundle=realpathSync(dir);}catch(e){if(code(e)!=='ENOENT')throw e;bundle=resolve(dir);}
  const rel=relative(bundle,stateParent);
  require(rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel),'observer_state_must_be_outside_bundle');
 }
 const interval=Number(e.DAIBILET_SITEMAP_CYCLE_INTERVAL_MINUTES??10);
 require(Number.isInteger(interval)&&interval>=1&&interval<=60,'interval_config');
 const now=Date.now(),lease=inspectLease(dir,scope,now);
 const cycle=observeCycle(e.DAIBILET_SITEMAP_CYCLE_SERVICE??'daibilet-events-sitemap-cycle.service',e.DAIBILET_SITEMAP_CYCLE_TIMER??'daibilet-events-sitemap-cycle.timer');
 require(!e.DAIBILET_SITEMAP_ACCESS_LOG||isAbsolute(e.DAIBILET_SITEMAP_ACCESS_LOG),'absolute_log_path_required');
 const passive=e.DAIBILET_SITEMAP_ACCESS_LOG?passiveSitemap5xx(e.DAIBILET_SITEMAP_ACCESS_LOG,now):null;
 const findings=findingsFor(lease,cycle,passive,now,interval);
 if(inspectOnly){console.info(JSON.stringify({event:'prepared_events_sitemap_alert_inspect_only',lease,findings,passive}));return;}
 const result=await runObserver({stateFile,findings,now,send:async text=>{
   // systemd loads existing protected source as a service credential; parse but never
   // export unrelated .env values to child process, state, argv or logs.
   const credential=e.CREDENTIALS_DIRECTORY;
   require(credential&&isAbsolute(credential),'telegram_credential_unavailable');
   const parsed=parseEnv(bounded(join(credential,'telegram-source'),65536).toString('utf8'));
   await makeTelegramSender(parsed.TELEGRAM_BOT_TOKEN,parsed.TELEGRAM_CHAT_ID)(text);
  }});
 console.info(JSON.stringify({event:'prepared_events_sitemap_alert_observed',lease,cycleSignals:Object.keys(findings).filter(k=>findings[k]&&findings[k]!==HEALTHY),...result}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 main().catch(()=>{console.error('prepared_events_sitemap_alert_observer_failed');process.exitCode=1;});
