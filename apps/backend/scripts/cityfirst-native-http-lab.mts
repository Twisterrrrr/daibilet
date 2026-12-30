import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from 'pg';
import {prepareTypedCityProjection,serializeProjectionReferences,hydrateVerifiedTypedCityProjection} from '../src/cityfirst-typed-projection.js';
import {writePhysicalProjection} from '../src/cityfirst-physical-projection.js';
import {isPublicCatalogExcludedMuseumAdmission,isTemporaryHpComboListingExcluded} from '../src/public-catalog-exclusions.js';
import {sessionHasCoverImage} from '../src/public-catalog-grouping.js';
import {matchesCatalogQuery} from '../src/public-catalog.dto.js';
const [fixtures,output,physicalRoot,lightMode]=process.argv.slice(2);if(!fixtures||!output)throw Error('fixture and output paths required');
if(physicalRoot){if(fs.existsSync(physicalRoot))throw Error('fresh physical root required');fs.mkdirSync(physicalRoot,{recursive:false});}
const backend=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),root=path.resolve(backend,'../..');
const dsn=(role:string)=>'postgresql://'+role+':'+role+'@127.0.0.1:15482/dot_spb_msk_lab';
const hash=(v:string)=>crypto.createHash('sha256').update(v).digest('hex');
const pub=new Client({connectionString:dsn('lab_publisher')}),rollback=new Client({connectionString:dsn('lab_rollback')});
const runNonce=Date.now().toString(36);const records:any[]=[];const children:any[]=[];const logs:string[]=[];let assertionCount=0;
const check=(v:any,desc:string)=>{assert(v,desc);records.push({pass:desc});assertionCount++};
const fixture=(label:'A'|'B',bad=false)=>{
 const buf=execFileSync('tar',['-xOf',path.join(fixtures,'physical-'+label+'.tar.gz'),label+'-physical/native.json']);
 const dto=JSON.parse(buf.toString('utf8'));const now=Date.now();dto.builtAt=now-100;dto.expiresAt=now+180000;dto.staleUntil=now+900000;
 // Synthetic fixture only; preserve original group/slot IDs, introduce type labels for path coverage.
 for(let i=0;i<dto.sessions.length;i++){let x=dto.sessions[i];x.category='Мероприятия';x.catalogCategory={slug:'events',title:'События'};const type=i%2?'performances':'concerts';x.catalogSubcategory={slug:type,title:i%2?'Спектакли':'Концерты'};x.landingSlugs=[i%2?'unusual-theatres':'concerts-genre'];if(!Array.isArray(x.tags))x.tags=[]}
 dto.sessions.find((x:any)=>x.citySlug==='moskva').title+=' LAB-'+label+' '+runNonce;
 const index=serializeProjectionReferences(prepareTypedCityProjection(dto.sessions,matchesCatalogQuery));dto.indexes={...dto.indexes,typedCityV1:index};
 if(bad){dto.indexes.typedCityV1.city.moskva.push('missing-id');assert.throws(()=>hydrateVerifiedTypedCityProjection(dto.sessions,dto.indexes.typedCityV1,matchesCatalogQuery))}
 else hydrateVerifiedTypedCityProjection(dto.sessions,dto.indexes.typedCityV1,matchesCatalogQuery);
 if(physicalRoot&&!bad){
  const source=hash(JSON.stringify(dto.sessions));const target=path.join(physicalRoot,'stage-'+label);
  const visible=dto.sessions.filter((r:any)=>!isPublicCatalogExcludedMuseumAdmission(r)&&!isTemporaryHpComboListingExcluded(r)&&sessionHasCoverImage(r));
  const built=writePhysicalProjection(target,dto,source,visible,matchesCatalogQuery);
  const manifestSha256=hash(built.manifestBody.toString('utf8'));fs.renameSync(target,path.join(physicalRoot,manifestSha256));
  dto.indexes.physicalCityV1={schemaVersion:1,manifestSha256,sourceSessionsSha256:source};
 }
 return dto;
};
async function publish(dto:any){const body=JSON.stringify(dto),digest=hash(body);const [{epoch,active}]=(await pub.query('select * from catalog_pointer.publish_local($1,$2,$3,$4,$5)',[body,digest,dto.builtAt,'dto-'+Date.now()+'-'+(Math.floor(Math.random()*1e6)),hash(JSON.stringify(dto.sessions))])).rows;check(active===true,'native pointer accepted fixture at epoch '+epoch);return {digest,epoch:Number(epoch)}}
const request=async(port:number,query:string)=>{const res=await fetch('http://127.0.0.1:'+port+'/api/public/events?'+query,{signal:AbortSignal.timeout(3000)});return {status:res.status,body:await res.json(),cache:res.headers.get('cache-control')}};
const waitFor=async(fn:()=>Promise<boolean>,ms=20000)=>{const deadline=Date.now()+ms;while(Date.now()<deadline){try{if(await fn())return true}catch{}await delay(250)}return false};
function start(port:number,typed:boolean){const env:NodeJS.ProcessEnv={};for(const k of ['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','ComSpec','COMSPEC','PATHEXT'])if(process.env[k])env[k]=process.env[k];Object.assign(env,{NODE_ENV:'test',PORT:String(port),DATABASE_URL:dsn('fixture'),DAIBILET_PG_CATALOG_READER_URL:dsn('lab_reader'),DAIBILET_PG_TRANSACTIONAL_CATALOG:'1',DAIBILET_CATALOG_REBUILD_MODE:'off',DAIBILET_PG_IDLE_POLL:'1',DAIBILET_PG_COMMITTED_LKG:path.join(root,'typed-lab-lkg-'+port,'pg-committed-lkg.json'),DAIBILET_CITYFIRST_TYPED:typed?'1':'0',DAIBILET_PUBLIC_STARTUP_WARM:'0',DAIBILET_ADMIN_STARTUP_WARM:'0',TEP_AUTO_SYNC_ENABLED:'0',ADMIN_EMAIL:'fixture@example.invalid',ADMIN_PASSWORD:'fixture-only'});
 if(typed&&physicalRoot){env.DAIBILET_CITYFIRST_PHYSICAL_LAB='1';env.DAIBILET_CITYFIRST_PHYSICAL_LAB_ROOT=physicalRoot;if(lightMode==='light')env.DAIBILET_CITYFIRST_PHYSICAL_LIGHT_LAB='1';}
 fs.mkdirSync(path.join(root,'typed-lab-lkg-'+port),{recursive:true}); const p=spawn(process.execPath,['--import','tsx','src/server-entry.ts'],{cwd:backend,env,windowsHide:true,stdio:['ignore','pipe','pipe']});p.stdout?.on('data',d=>logs.push(port+': '+String(d).slice(0,600)));p.stderr?.on('data',d=>logs.push(port+': '+String(d).slice(0,600)));children.push(p);return p}
const normalized=(body:any)=>JSON.stringify({...body,generatedAt:null});
const qs=['city=moskva&category=concerts','city=moskva&landing=concerts-genre','city=moskva&category=events','city=kazan&category=performances','city=moskva&category=concerts&limit=2&offset=2','city=moskva&landing=concerts-genre&minPrice=999','city=moskva&category=concerts&sort=price_asc','city=moskva&landing=concerts-genre&ageMax=12','city=moskva&category=concerts&landing=concerts-genre','city=unknown&category=concerts','city=moskva&category=missing-category','city=moskva&limit=48&sort=popular','city=kazan&limit=40&sort=popular','city=moskva&category=all','city=unknown'];
async function parity(label:string){for(const q of qs){const a=await request(15483,q),b=await request(15484,q);check(a.status===200&&b.status===200,label+' HTTP200 '+q);check(normalized(a.body)===normalized(b.body),label+' parity '+q);check(b.cache==='no-store',label+' no-store '+q)}}
try{
 await pub.connect();await rollback.connect();for(const [c,role] of [[pub,'lab_publisher'],[rollback,'lab_rollback']] as const){const r=(await c.query('select current_database() db,current_user role')).rows[0];check(r.db==='dot_spb_msk_lab'&&r.role===role,'disposable role '+role)}
 const A=await publish(fixture('A'));start(15483,false);start(15484,true);
 check(await waitFor(async()=>{const a=await request(15483,qs[0]),b=await request(15484,qs[0]);return a.status===200&&b.status===200}),'both local APIs ready');
 await parity('A');await delay(120);const B=await publish(fixture('B'));
 const bSeen=await waitFor(async()=>{const a=await request(15483,qs[2]),b=await request(15484,qs[2]);return a.status===200&&b.status===200&&JSON.stringify(a.body).includes('LAB-B')&&JSON.stringify(b.body).includes('LAB-B')});
 check(bSeen,'B visible in both resident APIs');await parity('B');
 const [{epoch}]=(await rollback.query('select catalog_pointer.rollback_local($1,$2) epoch',[B.epoch,A.digest])).rows;check(Number(epoch)===B.epoch+1,'native rollback increments epoch');
 check(await waitFor(async()=>{const a=await request(15483,qs[2]),b=await request(15484,qs[2]);return a.status===200&&b.status===200&&!JSON.stringify(a.body).includes('LAB-B')&&!JSON.stringify(b.body).includes('LAB-B')}),'rollback visible in both resident APIs');await parity('rollback A');
 fixture('B',true);check(true,'bad projection rejected by pre-publication validator');
 if(lightMode==='light'){check(logs.some(x=>x.startsWith('15484:')&&x.includes('catalog_physical_light_adopted')&&x.includes('fullDtoRows')), 'light API adopted metadata only');check(!logs.some(x=>x.startsWith('15484:')&&x.includes('catalog_pointer_adopted')), 'city-only light API never loaded full native DTO');}
 fs.writeFileSync(output,JSON.stringify({pass:true,assertionCount,records,scope:'actual local backend HTTP with disposable PostgreSQL and synthetic fixture; restricted local native pointer; delivery wrapper/WEB/real prod DB not covered',physicalSidecars:Boolean(physicalRoot),physicalLight:lightMode==='light'},null,2)+'\n');console.log('PASS',assertionCount,'assertions: native A/B/rollback, typed vs baseline HTTP; isolated fixture only');
}catch(e){fs.writeFileSync(output,JSON.stringify({pass:false,assertionCount,records,error:String(e),logs:logs.slice(-18)},null,2)+'\n');console.error(e);console.error(logs.slice(-12).join('\n'));process.exitCode=1}
finally{for(const p of children){p.kill();}await Promise.allSettled([pub.end(),rollback.end()]);}