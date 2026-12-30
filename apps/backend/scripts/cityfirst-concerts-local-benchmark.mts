import fs from 'node:fs';
import crypto from 'node:crypto';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {buildPublicCatalogDtoFromSessions,composeHydratedCatalogDto,matchesCatalogQuery,buildCatalogCitiesFacet} from '../src/public-catalog.dto.js';
import {isPublicCatalogExcludedMuseumAdmission,isTemporaryHpComboListingExcluded} from '../src/public-catalog-exclusions.js';
import {sessionHasCoverImage} from '../src/public-catalog-grouping.js';
import type {PublicSessionDto} from '../src/types/public.js';
import type {PublicCatalogQuery} from '../src/types/schemas.js';
const source=process.argv[2];
if(!source) throw Error('Supply frozen public catalog snapshot, not a database connection');
const bytes=fs.readFileSync(source);
const snap=JSON.parse(bytes.toString('utf8')) as {version:number,builtAt:number,sessions:PublicSessionDto[]};
assert.equal(snap.version,3);
const city='moskva'; const landing='concerts-genre';
const preparedStart=performance.now();
const visible=snap.sessions.filter(x=>!isPublicCatalogExcludedMuseumAdmission(x)&&!isTemporaryHpComboListingExcluded(x)&&sessionHasCoverImage(x));
const index=new Map(visible.map(x=>[String(x.id),x])); assert.equal(index.size,visible.length);
const cityIds=visible.filter(x=>matchesCatalogQuery(x,{city})).map(x=>String(x.id));
const concertsIds=visible.filter(x=>matchesCatalogQuery(x,{landing})).map(x=>String(x.id));
const inter=new Set(concertsIds);const cityConcertsIds=cityIds.filter(id=>inter.has(id));
const cityRows=cityIds.map(id=>index.get(id)!);
const nationwideConcertRows=concertsIds.map(id=>index.get(id)!);
const cityConcertRows=cityConcertsIds.map(id=>index.get(id)!);
const preparationMs=performance.now()-preparedStart;
assert(cityRows.length>0&&cityConcertRows.length>0,'production snapshot contains no pilot matches');
const cases:PublicCatalogQuery[]=[{}, {limit:24,offset:24},{limit:24,sort:'price_asc' as any},{minPrice:1000,maxPrice:5000},{ageMax:12},{q:'джаз'},{q:'рок'},{date:'today' as any},{date:'weekend' as any},{sort:'popular'},{sort:'random'},{excludeLanding:['family-kids']}].map(x=>({city,landing,limit:24,...x}));
const base=(q:PublicCatalogQuery)=>buildPublicCatalogDtoFromSessions(snap.sessions,q,{hydrateSlotsFromDb:false});
const candidate=(q:PublicCatalogQuery)=>composeHydratedCatalogDto({byIds:false,sourceSessions:cityRows,ranked:cityConcertRows.filter(row=>matchesCatalogQuery(row,q)),query:q,citiesFacet:buildCatalogCitiesFacet(nationwideConcertRows,q)});
// Exact comparison includes order, cards, all facets and ticket/group information in public payload; only generatedAt differs.
const stable=(r:any)=>JSON.stringify({...r,generatedAt:null});
let mismatches=0;const results=[];
for(let i=0;i<cases.length;i++){
 const q=cases[i]; const a=await base(q);const b=candidate(q);const match=stable(a)===stable(b);
 if(!match)mismatches++;
 results.push({case:i,match,baselineCount:a.total,candidateCount:b.total});
}
const measure=async(fn:(q:PublicCatalogQuery)=>any)=>{
 const times:number[]=[];for(let warm=0;warm<3;warm++)for(const q of cases)await fn(q);
 for(let turn=0;turn<12;turn++)for(const q of cases){const t=performance.now();await fn(q);times.push(performance.now()-t)}
 times.sort((a,b)=>a-b);return{n:times.length,p50Ms:+times[Math.floor(times.length*.5)].toFixed(3),p95Ms:+times[Math.floor(times.length*.95)].toFixed(3)};
};
const report={snapshotSHA256:crypto.createHash('sha256').update(bytes).digest('hex'),snapshotBuiltAt:new Date(snap.builtAt).toISOString(),snapshotBytes:bytes.length,nationalRows:snap.sessions.length,visible:visible.length,cityRows:cityRows.length,nationwideConcertRows:nationwideConcertRows.length,cityConcertRows:cityConcertRows.length,preparationMs:+preparationMs.toFixed(3),referencesBytes:Buffer.byteLength(JSON.stringify({cityIds,concertsIds,cityConcertsIds})),cases:results,parity:mismatches===0,base:await measure(base),scoped:await measure(candidate),scope:'frozen public V3 snapshot, in-process, no DB, server, WEB, delivery or publication; times exclude preparation and I/O'};
console.log(JSON.stringify(report,null,2));
if(mismatches)process.exitCode=1;