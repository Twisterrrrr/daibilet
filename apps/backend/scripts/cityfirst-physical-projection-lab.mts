import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {writePhysicalProjection,PhysicalProjectionReader} from '../src/cityfirst-physical-projection.js';
import {prepareTypedCityProjection} from '../src/cityfirst-typed-projection.js';
import {buildPublicCatalogDtoFromSessions,composeHydratedCatalogDto,matchesCatalogQuery,buildCatalogCitiesFacet} from '../src/public-catalog.dto.js';
import {sessionHasCoverImage} from '../src/public-catalog-grouping.js';
import {isPublicCatalogExcludedMuseumAdmission,isTemporaryHpComboListingExcluded} from '../src/public-catalog-exclusions.js';
import {EVENT_CATALOG_TAXONOMY} from '../src/catalog-taxonomy.js';
import type {PublicSessionDto} from '../src/types/public.js';
import type {PublicCatalogQuery} from '../src/types/schemas.js';
const [source,dir,out]=process.argv.slice(2);
if(!source||!dir||!out)throw Error('Usage: frozen public V3 snapshot, fresh projection directory, receipt path');
if(fs.existsSync(dir))throw Error('projection output already exists; generation is immutable');
const sha=(b:Buffer|string)=>crypto.createHash('sha256').update(b).digest('hex');
const bytes=fs.readFileSync(source),snap=JSON.parse(bytes.toString('utf8')) as {version:number,builtAt:number,sessions:PublicSessionDto[]};assert.equal(snap.version,3);
const visible=snap.sessions.filter(r=>!isPublicCatalogExcludedMuseumAdmission(r)&&!isTemporaryHpComboListingExcluded(r)&&sessionHasCoverImage(r));
const index=prepareTypedCityProjection(visible,matchesCatalogQuery);
const {manifest,manifestBody,buildMs,shardCount}=writePhysicalProjection(dir,snap,sha(bytes),visible,matchesCatalogQuery);
const files=manifest.files, cityFiles=manifest.cityFiles,rowLocations=manifest.rowLocations,facets=manifest.facets;
class Reader extends PhysicalProjectionReader {
  constructor(root:string,expected:string){super(root,expected,matchesCatalogQuery)}
  query(q:PublicCatalogQuery){const {cityRows,ranked,nationalRows}=this.select(q);
   return composeHydratedCatalogDto({byIds:false,sourceSessions:cityRows,ranked,query:q,citiesFacet:buildCatalogCitiesFacet(nationalRows,q)});
  }
}
const compare=(a:any,b:any)=>JSON.stringify({...a,generatedAt:null})===JSON.stringify({...b,generatedAt:null});
const base=(q:PublicCatalogQuery)=>buildPublicCatalogDtoFromSessions(snap.sessions,q,{hydrateSlotsFromDb:false});
const targetList:{axis:'category'|'landing',key:string,city:string}[]=[];const broad=new Set([...EVENT_CATALOG_TAXONOMY.map(t=>t.slug),...visible.flatMap(r=>[String(r.category??''),String(r.catalogCategory?.slug??'')]).filter(Boolean)]);
for(const [axis,keys] of [['category',[...broad]],['landing',[...index.landingIndex.keys()]]] as const){for(const key of keys){const cross=axis==='category'?index.cityCategory:index.cityLanding;const rank=index.canonicalCityKeys.map(city=>({city,n:cross.get(city)?.get(key)?.length??0})).sort((a,b)=>b.n-a.n);const city=(rank.find(x=>x.city==='moskva'&&x.n>=10)??rank[0])?.city??'moskva';targetList.push({axis,key,city})}}
const qlist=targetList.flatMap(t=>[{}, {offset:24},{sort:'price_asc'},{ageMax:12},{minPrice:1000,maxPrice:5000},{sort:'popular'},{date:'weekend'},{q:'музыка'}].map(x=>({city:t.city,[t.axis]:t.key,limit:24,...x} as PublicCatalogQuery)));
const rd=new Reader(dir,sha(manifestBody));let matched=0;const failures:number[]=[];
for(let i=0;i<qlist.length;i++){const q=qlist[i];if(compare(await base(q),rd.query(q)))matched++;else failures.push(i)}
// Additional combined category × landing cases.
const combos:PublicCatalogQuery[]=[{city:'moskva',category:'concerts',landing:'concerts-genre',limit:24},{city:'moskva',category:'events',landing:'standup',limit:24},{city:'moskva',category:'excursions',landing:'walking-tours',limit:24}];
for(let i=0;i<combos.length;i++)if(compare(await base(combos[i]),rd.query(combos[i])))matched++;else failures.push(qlist.length+i);
const stats=(v:number[])=>{const a=[...v].sort((a,b)=>a-b);return{n:a.length,p50:+a[Math.floor(a.length*.5)].toFixed(3),p95:+a[Math.floor(a.length*.95)].toFixed(3)}};
const coldMs:number[]=[],coldBytes:number[]=[],coldA:number[]=[],warmA:number[]=[],warmB:number[]=[];
for(const t of targetList){const q:PublicCatalogQuery={city:t.city,[t.axis]:t.key,limit:24};let tick=performance.now();const a=JSON.parse(fs.readFileSync(source,'utf8'));await buildPublicCatalogDtoFromSessions(a.sessions,q,{hydrateSlotsFromDb:false});coldA.push(performance.now()-tick);tick=performance.now();const r=new Reader(dir,sha(manifestBody));r.query(q);coldMs.push(performance.now()-tick);coldBytes.push(r.bytesRead)}
const warm=new Reader(dir,sha(manifestBody));for(let round=0;round<3;round++)for(const q of qlist){if(round%2===0){let t=performance.now();await base(q);warmA.push(performance.now()-t);t=performance.now();warm.query(q);warmB.push(performance.now()-t)}else{let t=performance.now();warm.query(q);warmB.push(performance.now()-t);t=performance.now();await base(q);warmA.push(performance.now()-t)}}
const totalDisk=Object.values(files).reduce((a,x)=>a+x.size,manifestBody.length);const report={schema:1,sourceSHA:manifest.sourceSha,sourceBuiltAt:new Date(snap.builtAt).toISOString(),sourceBytes:bytes.length,recordsStoredOnce:Object.keys(rowLocations).length,cityRecordShards:shardCount,cityAliasDocuments:Object.keys(cityFiles).length,categoryKeys:index.categoryIndex.size,landingKeys:index.landingIndex.size,primaryCitySlugs:new Set(snap.sessions.map(x=>x.citySlug).filter(Boolean)).size,facetBytes:files[facets].size,manifestBytes:manifestBody.length,generationBytes:totalDisk,generationSHA:sha(manifestBody),buildMs:+buildMs.toFixed(2),parity:{matched,total:qlist.length+combos.length,failures},cold:{baselineMs:stats(coldA),shardedMs:stats(coldMs),baselineBytes:bytes.length,shardedBytes:stats(coldBytes)},warm:{baselineMs:stats(warmA),shardedMs:stats(warmB),recordCacheMaxFiles:4,recordCacheRawBytes:14*1024*1024},scope:'actual file-sharded offline prototype; one immutable generation, no second active pointer; native package/DB/HTTP/WEB wiring not covered'};
fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));if(failures.length)process.exitCode=1;