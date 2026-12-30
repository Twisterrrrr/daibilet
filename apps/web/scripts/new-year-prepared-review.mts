import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {LANDING_CITY_SLUGS} from '../src/lib/landing-city';
import {citySlug} from '../src/lib/routes';
import {normalizeKnownCitySlug} from '../src/lib/landing-routes';
import {prepareThematicPreviewSourceFromSnapshot,buildPreparedThematicPreviewData,type PreviewCatalogSnapshot} from '../app/new-year-ux-preview/preview-data';
import {resolveNewYearLandingFromSource} from '../app/new-year-ux-preview/new-year-landing-data';
import {readPreparedNewYearFromRoot} from '../app/new-year-ux-preview/new-year-prepared-review';
const [sourceFile,target,out]=process.argv.slice(2);
assert(sourceFile&&target&&out&&!fs.existsSync(target));assert(path.isAbsolute(target));
const hash=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
const input=fs.readFileSync(sourceFile),capture=JSON.parse(input.toString('utf8'));
let snapshot:PreviewCatalogSnapshot;
const exactApi=Boolean(capture.snapshot && capture.pages && capture.sourceSHA);
if(exactApi){
 snapshot=capture.snapshot;
 assert.equal(snapshot.events.length,snapshot.total);
 assert.equal(capture.pages.reduce((n:number,p:any)=>n+p.rows,0),snapshot.total);
 assert.match(capture.sourceSHA,/^[a-f0-9]{64}$/);
}else{
 assert.equal(capture.version,3);assert.equal(capture.sessions.length,4192);
 const rawEvents=capture.sessions.filter((r:any)=>Array.isArray(r.landingSlugs)&&r.landingSlugs.includes('new-year'));
 snapshot={events:rawEvents,total:rawEvents.length,generatedAt:new Date(capture.builtAt).toISOString()};
}
const events=snapshot.events;
const start=performance.now();
const prepared=prepareThematicPreviewSourceFromSnapshot('new-year',snapshot);
const national=buildPreparedThematicPreviewData(prepared);
const geos=new Set<string>(Object.keys(LANDING_CITY_SLUGS).map(x=>normalizeKnownCitySlug(x)).filter(Boolean) as string[]);
for(const f of [...national.facets.cities,...national.facets.regions]){if(f.name&&f.count>0){const slug=normalizeKnownCitySlug(citySlug({name:f.name}));if(slug)geos.add(slug)}}
const scopes:Record<string,{file:string;sha256:string;bytes:number}>=Object.create(null);
const stage=target+'.partial';fs.mkdirSync(stage);
for(const key of ['all',...geos]){
 const item=resolveNewYearLandingFromSource(prepared,key==='all'?null:key);
 if(!item)continue;
 const file=hash(key).slice(0,24)+'.json',data=Buffer.from(JSON.stringify(item));
 fs.writeFileSync(path.join(stage,file),data,{flag:'wx'});scopes[key]={file,sha256:hash(data),bytes:data.length};
}
const sourceSnapshotBody=Buffer.from(JSON.stringify(snapshot)),sourceFileName=hash('source-snapshot').slice(0,24)+'.json';
fs.writeFileSync(path.join(stage,sourceFileName),sourceSnapshotBody,{flag:'wx'});
const manifest=Buffer.from(JSON.stringify({schema:1,expiresAt:Date.now()+3600000,sourceSha256:hash(input),sourceSnapshot:{file:sourceFileName,sha256:hash(sourceSnapshotBody),bytes:sourceSnapshotBody.length},scopes}));
fs.writeFileSync(path.join(stage,'manifest.json'),manifest,{flag:'wx'});fs.renameSync(stage,target);
const buildMs=performance.now()-start,pin=hash(manifest);
for(const key of Object.keys(scopes)){const expected=resolveNewYearLandingFromSource(prepared,key==='all'?null:key);const actual=readPreparedNewYearFromRoot(target,pin,key==='all'?null:key);assert(expected&&actual);assert.equal(hash(JSON.stringify(actual.data)),hash(JSON.stringify(expected.data)));assert.deepEqual(actual.geo,expected.geo)}
const stats=(xs:number[])=>{const a=xs.slice().sort((a,b)=>a-b);return {n:a.length,p50:a[Math.floor(a.length/2)],p95:a[Math.min(a.length-1,Math.ceil(a.length*.95)-1)]}};
const cases=['all','moscow','saint-petersburg','kazan'].filter(k=>Object.hasOwn(scopes,k));
const results=[];
for(const key of cases){
 const baseline:number[]=[],fast:number[]=[];
 for(let i=0;i<20;i++){
  let t=performance.now();const old=resolveNewYearLandingFromSource(prepareThematicPreviewSourceFromSnapshot('new-year',snapshot),key==='all'?null:key);baseline.push(performance.now()-t);
  t=performance.now();const next=readPreparedNewYearFromRoot(target,pin,key==='all'?null:key);fast.push(performance.now()-t);assert.equal(hash(JSON.stringify(next?.data)),hash(JSON.stringify(old?.data)));
 }
 const loaded=readPreparedNewYearFromRoot(target,pin,key==='all'?null:key)!;
 results.push({key,baseline:stats(baseline),prepared:stats(fast),sourceBytes:Buffer.byteLength(JSON.stringify(snapshot.events)),readBytes:scopes[key].bytes+manifest.length,items:loaded.data.items.length,total:loaded.data.total});
}
assert.throws(()=>readPreparedNewYearFromRoot(target,'0'.repeat(64)));
const targetFile=path.join(target,scopes.all.file),original=fs.readFileSync(targetFile);fs.writeFileSync(targetFile,Buffer.concat([original,Buffer.from(' ')]));
try{assert.throws(()=>readPreparedNewYearFromRoot(target,pin))}finally{fs.writeFileSync(targetFile,original)}
fs.writeFileSync(out,JSON.stringify({pass:true,scope:exactApi?'exact native API snapshot from frozen public catalog in isolated local fixture DB; same-input JSON parity, not production':'offline public frozen raw DTO rows, exact projection vs old grouping on same input; NOT API/production parity',sourceSHA:hash(input),reviewPin:pin,scopes:Object.keys(scopes).length,rawRows:events.length,buildMs,results},null,2));
console.log(JSON.stringify({pin,scopes:Object.keys(scopes).length,rawRows:events.length,buildMs,results},null,2));
