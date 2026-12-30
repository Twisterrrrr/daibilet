/** Immutable addressed catalog generation. No active pointer or transport authority. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {prepareTypedCityProjection} from './cityfirst-typed-projection.js';
import {writePlacesPhysicalScopes, type PlacesPhysicalIndex, type PlacePhysicalSlice} from './cityfirst-places-physical.js';
import type {PublicSessionDto} from './types/public.js';
import type {PublicCatalogQuery} from './types/schemas.js';
import type {PreparedHomeCatalogRead} from './public-catalog.dto.js';
type Predicate=(row:PublicSessionDto,query:PublicCatalogQuery)=>boolean;
const sha=(b:Buffer|string)=>crypto.createHash('sha256').update(b).digest('hex');
const own=<T>(obj:Record<string,T>,key:string):T|undefined=>Object.hasOwn(obj,key)?obj[key]:undefined;
type RefObject=Record<string,readonly string[]>;
type CityIndex={ids:readonly string[];categories:RefObject;landings:RefObject};
type Manifest={schema:1;sourceSha:string;sourceBuiltAt:number;fullRecords:number;visibleRecords:number;files:Record<string,{size:number,sha:string}>;cityFiles:Record<string,string>;rowLocations:Record<string,string>;facets:string;places?:PlacesPhysicalIndex;home?:string};
export function syncPhysicalDirectory(dir:string){const fd=fs.openSync(dir,'r');try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
function writePhysicalFile(target:string,body:Buffer,durable:boolean){const fd=fs.openSync(target,'wx',0o640);try{fs.writeFileSync(fd,body);if(durable)fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
export function writePhysicalProjection(dir:string,snap:{builtAt:number;sessions:PublicSessionDto[];placesV1?:unknown;home?:PreparedHomeCatalogRead|null},sourceSha:string,visible:PublicSessionDto[],match:Predicate,durable=false){
const index=prepareTypedCityProjection(visible,match);
const stage=dir+'.partial-'+process.pid;if(fs.existsSync(stage))throw Error('stage already exists');fs.mkdirSync(stage,{recursive:false,mode:0o750});
const files:Manifest['files']={},cityFiles:Manifest['cityFiles']=Object.create(null),rowLocations:Manifest['rowLocations']=Object.create(null);
const startBuild=performance.now();
const write=(rel:string,data:unknown)=>{const body=Buffer.from(JSON.stringify(data));const target=path.join(stage,rel);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o750});writePhysicalFile(target,body,durable);files[rel]={size:body.length,sha:sha(body)};return rel};
const shards=new Map<string,PublicSessionDto[]>();
for(const r of snap.sessions){const key=String(r.citySlug||r.sourceCitySlug||'unassigned').trim().toLowerCase();let rows=shards.get(key);if(!rows){rows=[];shards.set(key,rows)}rows.push(r)}
for(const [key,rows] of shards){const rel=write('records/'+sha(key).slice(0,24)+'.json',rows);for(const r of rows){if(Object.hasOwn(rowLocations,r.id))throw Error('duplicate record');rowLocations[r.id]=rel}}
assert.equal(Object.keys(rowLocations).length,snap.sessions.length);
for(const [city,ids] of index.cityIndex){const doc:CityIndex={ids,categories:Object.fromEntries(index.cityCategory.get(city)??[]),landings:Object.fromEntries(index.cityLanding.get(city)??[])};cityFiles[city]=write('cities/'+sha(city).slice(0,24)+'.json',doc)}
// Only fields the existing conditional city facet predicate needs. No descriptions, purchases, widget payload, raw provider records, or media URL.
// Keep source order and slot start times (not full slot details).
const compact=(r:PublicSessionDto)=>({
 id:r.id,city:r.city,destination:r.destination,citySlug:r.citySlug,sourceCitySlug:r.sourceCitySlug,
 title:r.title,venue:r.venue,category:r.category,
 catalogCategory:r.catalogCategory,catalogSubcategory:r.catalogSubcategory,subcategories:r.subcategories,tags:r.tags,
 catalogLists:r.catalogLists,landingSlugs:r.landingSlugs,priceFrom:r.priceFrom,ageLimit:r.ageLimit,
 startsAt:r.startsAt,timeBucket:r.timeBucket,timeZone:r.timeZone,kind:r.kind,sourceStatus:r.sourceStatus,
 upcomingSlots:r.upcomingSlots?.map(x=>({startsAt:x.startsAt}))
}) as unknown as PublicSessionDto;
const facets=write('facet-basis.json',{rows:visible.map(compact),categories:Object.fromEntries(index.categoryIndex),landings:Object.fromEntries(index.landingIndex)});
const places=snap.placesV1===undefined?undefined:writePlacesPhysicalScopes(snap.placesV1,snap.builtAt,(city,type,slice)=>write('places/'+sha(city+'|'+type).slice(0,24)+'.json',slice));
const home=snap.home?write('home.json',snap.home):undefined;
const manifest:Manifest={...(places?{places}:{}),...(home?{home}:{}),schema:1,sourceSha,sourceBuiltAt:snap.builtAt,fullRecords:snap.sessions.length,visibleRecords:visible.length,files,cityFiles,rowLocations,facets};
const manifestBody=Buffer.from(JSON.stringify(manifest));writePhysicalFile(path.join(stage,'manifest.json'),manifestBody,durable);
if(durable){for(const name of ['records','cities','places']){const d=path.join(stage,name);if(fs.existsSync(d))syncPhysicalDirectory(d)}syncPhysicalDirectory(stage)}
fs.renameSync(stage,dir);if(durable)syncPhysicalDirectory(path.dirname(dir));
return {manifest,manifestBody,buildMs:performance.now()-startBuild,shardCount:shards.size};
}
export class PhysicalProjectionReader{
 m:Manifest; digest:string; bytesRead=0; reads=0; cityCache=new Map<string,CityIndex>(); recordsCache=new Map<string,Map<string,PublicSessionDto>>(); basis?:{rows:Map<string,PublicSessionDto>;categories:RefObject;landings:RefObject};
 constructor(private root:string,expected:string, private match:Predicate){const b=fs.readFileSync(path.join(root,'manifest.json'));this.bytesRead+=b.length;this.reads++;this.digest=sha(b);assert.equal(this.digest,expected);this.m=JSON.parse(b.toString('utf8'));assert.equal(this.m.schema,1)}
 read<T>(rel:string):T{assert(/^(records|cities|places)\/[a-f0-9]{24}\.json$|^(facet-basis|home)\.json$/.test(rel));const e=own(this.m.files,rel);assert(e);const b=fs.readFileSync(path.join(this.root,rel));this.bytesRead+=b.length;this.reads++;assert.equal(b.length,e.size);assert.equal(sha(b),e.sha);return JSON.parse(b.toString('utf8')) as T}
 places(city:string,type:string='all'){const scopes=this.m.places?.scopes;const cityScopes=scopes?own(scopes,city):undefined;const file=cityScopes?own(cityScopes,type):undefined;return file?this.read<PlacePhysicalSlice>(file):null}
 home(){if(!this.m.home)return null;const v=this.read<PreparedHomeCatalogRead>(this.m.home);assert(Array.isArray(v.pageRows)&&v.pageRows.length<=40&&Number.isSafeInteger(v.total)&&v.total>=v.pageRows.length&&v.facets);return v}
 facet(){if(!this.basis){const b=this.read<{rows:PublicSessionDto[];categories:RefObject;landings:RefObject}>(this.m.facets);this.basis={rows:new Map(b.rows.map(x=>[x.id,x])),categories:b.categories,landings:b.landings}}return this.basis}
 city(key:string){const file=own(this.m.cityFiles,key)??own(this.m.cityFiles,key.trim().toLowerCase());if(!file)return {ids:[],categories:{},landings:{}};let c=this.cityCache.get(file);if(!c){c=this.read<CityIndex>(file);if(this.cityCache.size>=8)this.cityCache.delete(this.cityCache.keys().next().value!);this.cityCache.set(file,c)}return c}
 records(ids:readonly string[]){
   const used=new Map<string,Map<string,PublicSessionDto>>();
   const result:PublicSessionDto[]=[];
   const budget=14*1024*1024,maxFiles=4;
   for(const id of ids){
     const shard=own(this.m.rowLocations,id);assert(shard);
     let rows=used.get(shard);
     if(!rows){
       rows=this.recordsCache.get(shard);
       if(rows){this.recordsCache.delete(shard);this.recordsCache.set(shard,rows);}
       else {
         rows=new Map(this.read<PublicSessionDto[]>(shard).map(x=>[x.id,x]));
         const size=own(this.m.files,shard)?.size??0;
         if(size>0&&size<=budget){
           const currentBytes=()=>[...this.recordsCache.keys()].reduce((sum,k)=>sum+(own(this.m.files,k)?.size??0),0);
           while(this.recordsCache.size&&(this.recordsCache.size>=maxFiles||currentBytes()+size>budget))
             this.recordsCache.delete(this.recordsCache.keys().next().value!);
           this.recordsCache.set(shard,rows);
         }
       }
       used.set(shard,rows);
     }
     const r=rows.get(id);assert(r);result.push(r);
   }
   return result;
 }
 select(q:PublicCatalogQuery){const c=this.city(q.city!);const f=this.facet();let ids=c.ids,national:readonly string[]=[...f.rows.keys()];const intersect=(a:readonly string[],b:readonly string[])=>{const s=new Set(b);return a.filter(x=>s.has(x))};
  if(q.category&&q.category!=='all'){ids=own(c.categories,q.category)??[];national=own(f.categories,q.category)??[]}
  if(q.landing&&q.landing!=='all'){ids=q.category&&q.category!=='all'?intersect(ids,own(c.landings,q.landing)??[]):own(c.landings,q.landing)??[];national=q.category&&q.category!=='all'?intersect(national,own(f.landings,q.landing)??[]):own(f.landings,q.landing)??[]}
  const cityRows=this.records(c.ids);const selected=new Set(ids);const ranked=cityRows.filter(r=>selected.has(r.id)&&this.match(r,q));const nationalRows=national.map(id=>{const r=f.rows.get(id);assert(r);return r});
  return {cityRows,ranked,nationalRows};
 }
}
