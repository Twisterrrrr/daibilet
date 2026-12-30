import fs from 'node:fs';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {Client} from 'pg';
import {writePhysicalProjection} from '../src/cityfirst-physical-projection.js';
import {prepareTypedCityProjection,serializeProjectionReferences} from '../src/cityfirst-typed-projection.js';
import {matchesCatalogQuery} from '../src/public-catalog.dto.js';
import {sessionHasCoverImage} from '../src/public-catalog-grouping.js';
import {isPublicCatalogExcludedMuseumAdmission,isTemporaryHpComboListingExcluded} from '../src/public-catalog-exclusions.js';
import {resolveEditorialEventGroupImage} from '../src/event-cover-images.js';
const [source,rootDir,out]=process.argv.slice(2);assert(source&&rootDir&&out&&!fs.existsSync(rootDir));fs.mkdirSync(rootDir);
const root=path.resolve(rootDir),physical=path.join(root,'physical');fs.mkdirSync(physical);
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const sha=(x:Buffer|string)=>createHash('sha256').update(x).digest('hex');
const raw=fs.readFileSync(source),dto=JSON.parse(raw.toString('utf8'));assert.equal(dto.sessions.length,4192);assert.equal(dto.version,3);
dto.sessions=dto.sessions.map((row:any)=>{const image=resolveEditorialEventGroupImage(row.groupKey),slug=row.eventPagePublishedSlug||row.eventPageIndexableSlug;return {...row,...(image?{imageUrl:image}:{}),...(row.eventPageSlug&&row.eventPageSlug!==slug?{eventPageSlug:slug??null}:{})}});
const now=Date.now();dto.builtAt=now-100;dto.expiresAt=now+900000;dto.staleUntil=now+1800000;
const visible=dto.sessions.filter((r:any)=>!isPublicCatalogExcludedMuseumAdmission(r)&&!isTemporaryHpComboListingExcluded(r)&&sessionHasCoverImage(r));
const sourceSessionsSha256=sha(JSON.stringify(dto.sessions)),target=path.join(physical,'stage');
const built=writePhysicalProjection(target,dto,sourceSessionsSha256,visible,matchesCatalogQuery),manifestSha256=sha(built.manifestBody);
fs.renameSync(target,path.join(physical,manifestSha256));
dto.indexes={...dto.indexes,typedCityV1:serializeProjectionReferences(prepareTypedCityProjection(dto.sessions,matchesCatalogQuery)),physicalCityV1:{schemaVersion:1,manifestSha256,sourceSessionsSha256}};
const idx=prepareTypedCityProjection(visible,matchesCatalogQuery);
const cities=idx.canonicalCityKeys.map(city=>({city,n:idx.cityIndex.get(city)?.length||0})).sort((a,b)=>b.n-a.n).slice(0,5);
const queries=cities.flatMap(({city})=>{const type=[...(idx.cityCategory.get(city)||new Map()).entries()].sort((a,b)=>b[1].length-a[1].length).find(([key])=>key!=='all')?.[0];return ['city='+encodeURIComponent(city)+'&limit=24&sort=popular',...(type?['city='+encodeURIComponent(city)+'&category='+encodeURIComponent(type)+'&limit=24']:[])]});
const dsn=(r:string)=>'postgresql://'+r+':'+r+'@127.0.0.1:15482/dot_spb_msk_lab';
const pub=new Client({connectionString:dsn('lab_publisher')});await pub.connect();
const ident=(await pub.query('select current_database() db,current_user role')).rows[0];assert.equal(ident.db,'dot_spb_msk_lab');assert.equal(ident.role,'lab_publisher');
const text=JSON.stringify(dto);const result=(await pub.query('select * from catalog_pointer.publish_local($1,$2,$3,$4,$5)',[text,sha(text),dto.builtAt,'dto-'+now+'-1',sha(JSON.stringify(dto.sessions))])).rows[0];assert.equal(result.active,true);await pub.end();
const safe:NodeJS.ProcessEnv={};for(const k of ['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','ComSpec','COMSPEC','PATHEXT'])if(process.env[k])safe[k]=process.env[k];
const stats=(a:number[])=>{const x=[...a].sort((a,b)=>a-b);return {n:x.length,p50:x[Math.floor(x.length/2)],p95:x[Math.min(x.length-1,Math.ceil(x.length*.95)-1)]}};
const rss=(pid:number)=>Number(execFileSync('powershell.exe',['-NoProfile','-Command','(Get-Process -Id '+pid+').WorkingSet64'],{encoding:'utf8'}).trim());
const children:any[]=[];
async function variant(label:string,typed:boolean,light:boolean){
 const port=15491;const lkg=path.join(root,label);fs.mkdirSync(lkg);
 const env={...safe,NODE_ENV:'test',PORT:String(port),DATABASE_URL:dsn('fixture'),DAIBILET_PG_CATALOG_READER_URL:dsn('lab_reader'),DAIBILET_PG_TRANSACTIONAL_CATALOG:'1',DAIBILET_CATALOG_REBUILD_MODE:'off',DAIBILET_PG_IDLE_POLL:'1',DAIBILET_PG_COMMITTED_LKG:path.join(lkg,'pg-committed-lkg.json'),DAIBILET_CITYFIRST_TYPED:typed?'1':'0',DAIBILET_CITYFIRST_PHYSICAL_LAB:typed?'1':'0',DAIBILET_CITYFIRST_PHYSICAL_LIGHT_LAB:light?'1':'0',DAIBILET_CITYFIRST_PHYSICAL_LAB_ROOT:physical,DAIBILET_PUBLIC_STARTUP_WARM:'0',DAIBILET_ADMIN_STARTUP_WARM:'0',TEP_AUTO_SYNC_ENABLED:'0',ADMIN_EMAIL:'fixture@example.invalid',ADMIN_PASSWORD:'fixture-only'};
 const logs:string[]=[];const p=spawn(process.execPath,['--import','tsx','src/server-entry.ts'],{cwd:backend,env,windowsHide:true,stdio:['ignore','pipe','pipe']});p.stdout.on('data',d=>logs.push(String(d)));p.stderr.on('data',d=>logs.push(String(d)));children.push(p);
 try{
  let ready=false;for(let i=0;i<80;i++){if(p.exitCode!==null)break;try{const res=await fetch('http://127.0.0.1:'+port+'/api/public/events?'+queries[0],{signal:AbortSignal.timeout(10000)});if(res.ok){await res.text();ready=true;break}}catch{}await delay(250)}
  if(!ready)throw Error(label+' API not ready '+logs.slice(-4).join(''));
  const times:number[]=[],bodies:string[]=[];const cold:number[]=[];
  for(let round=0;round<4;round++)for(let k=0;k<queries.length;k++){
    const t=performance.now();const res=await fetch('http://127.0.0.1:'+port+'/api/public/events?'+queries[k],{signal:AbortSignal.timeout(15000)});assert.equal(res.status,200,label+' '+queries[k]);const body=await res.json();const ms=performance.now()-t;
    if(round===0){bodies.push(sha(JSON.stringify({...body,generatedAt:null})));cold.push(ms)}else times.push(ms)
  }
  const adoption=logs.filter(x=>x.includes('catalog_physical_light_adopted')||x.includes('catalog_pointer_adopted'));
  if(light){assert(adoption.some(x=>x.includes('catalog_physical_light_adopted')));assert(!adoption.some(x=>x.includes('catalog_pointer_adopted')))}
  return {label,bodyHashes:bodies,cold:stats(cold),warm:stats(times),rssMiB:rss(p.pid!)/1048576,adoption:adoption.map(x=>x.slice(0,300))};
 }finally{p.kill();await delay(350)}
}
try{
 const a=await variant('legacy-full',false,false);
 const b=await variant('physical-plus-full',true,false);
 const c=await variant('physical-light',true,true);
 assert.deepEqual(b.bodyHashes,a.bodyHashes);assert.deepEqual(c.bodyHashes,a.bodyHashes);
 const result={scope:'actual frozen public DTO 4192 records, disposable local PostgreSQL with synthetic runtime/order data; city-only API, not full WEB',sourceSHA:sha(raw),queries,parity:queries.length,variants:[a,b,c]};
 fs.writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}catch(e){fs.writeFileSync(out,JSON.stringify({pass:false,error:String(e)},null,2));console.error(e);process.exitCode=1}
finally{for(const p of children)if(p.exitCode===null)p.kill()}
