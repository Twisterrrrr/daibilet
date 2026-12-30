import fs from 'node:fs';
import crypto from 'node:crypto';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {buildPublicCatalogDtoFromSessions,composeHydratedCatalogDto,matchesCatalogQuery,buildCatalogCitiesFacet} from '../src/public-catalog.dto.js';
import {isPublicCatalogExcludedMuseumAdmission,isTemporaryHpComboListingExcluded} from '../src/public-catalog-exclusions.js';
import {sessionHasCoverImage} from '../src/public-catalog-grouping.js';
import {EVENT_CATALOG_TAXONOMY,resolveEventTaxonomy} from '../src/catalog-taxonomy.js';
import {prepareTypedCityProjection,selectTypedProjection,serializeProjectionReferences} from '../src/cityfirst-typed-projection.js';
import type {PublicSessionDto} from '../src/types/public.js';
import type {PublicCatalogQuery} from '../src/types/schemas.js';
const input=process.argv[2], output=process.argv[3];
if(!input||!output)throw Error('Expected public V3 snapshot and local report output');
const bytes=fs.readFileSync(input),snap=JSON.parse(bytes.toString('utf8')) as {version:number,builtAt:number,sessions:PublicSessionDto[]};assert.equal(snap.version,3);
const visible=snap.sessions.filter(r=>!isPublicCatalogExcludedMuseumAdmission(r)&&!isTemporaryHpComboListingExcluded(r)&&sessionHasCoverImage(r));
const start=performance.now();const p=prepareTypedCityProjection(visible,matchesCatalogQuery);const prepareMs=performance.now()-start;
const refJson=JSON.stringify(serializeProjectionReferences(p));
const aliasMismatches=[...p.categoryIndex].filter(([key,ids])=>JSON.stringify(ids)!==JSON.stringify(visible.filter(x=>matchesCatalogQuery(x,{category:key})).map(x=>String(x.id))));assert.equal(aliasMismatches.length,0,'category alias coverage drift');
assert.equal([...p.primaryBuckets.values()].reduce((a,v)=>a+v.length,0),visible.length);
assert.equal(new Set([...p.primaryBuckets.values()].flat()).size,visible.length);
const fallback={unclassified:0,suggested:0,hold:0};for(const r of visible){if(r.catalogSubcategory?.slug)continue;fallback.unclassified++;const resolved=resolveEventTaxonomy({title:r.title,category:r.category,sourceSubcategories:r.subcategories,tags:r.tags,landingSlugs:r.landingSlugs,venue:r.venue,priceFrom:r.priceFrom});if(resolved.subcategory&&resolved.confidence!=='low')fallback.suggested++;else fallback.hold++}
const cases:{axis:'category'|'landing';key:string;city:string;national:number;cityCount:number;queries:PublicCatalogQuery[]}[]=[];
const add=(axis:'category'|'landing',key:string)=>{
 const national=(axis==='category'?p.categoryIndex:p.landingIndex).get(key)??[];
 const cross=axis==='category'?p.cityCategory:p.cityLanding;
 const ranks=p.canonicalCityKeys.map(city=>({city,n:(cross.get(city)?.get(key)??[]).length})).sort((a,b)=>b.n-a.n);
 const top=ranks[0]; if(!top||!top.n){cases.push({axis,key,city:'moskva',national:national.length,cityCount:0,queries:[{city:'moskva',[axis]:key,limit:24}]});return}
 const city=(ranks.find(x=>x.city==='moskva'&&x.n>=10)??top).city;
 const cityCount=(cross.get(city)?.get(key)??[]).length;
 const variants:PublicCatalogQuery[]=[{}, {offset:24}, {sort:'price_asc'}, {ageMax:12}, {minPrice:1000,maxPrice:5000}, {sort:'popular'}, {date:'weekend'}, {q:'музыка'}];
 cases.push({axis,key,city,national:national.length,cityCount,queries:variants.map(q=>({city,[axis]:key,limit:24,...q}))});
};
for(const key of EVENT_CATALOG_TAXONOMY.map(t=>t.slug))add('category',key);
const broad = new Set(visible.flatMap(r=>[String(r.category??''),String(r.catalogCategory?.slug??'')]).filter(Boolean)); for(const key of broad)if(!EVENT_CATALOG_TAXONOMY.some(t=>t.slug===key))add('category',key);
for(const key of p.landingIndex.keys())add('landing',key);
const base=(q:PublicCatalogQuery)=>buildPublicCatalogDtoFromSessions(snap.sessions,q,{hydrateSlotsFromDb:false});
const scoped=(q:PublicCatalogQuery)=>{const r=selectTypedProjection(p,q,matchesCatalogQuery);return composeHydratedCatalogDto({byIds:false,sourceSessions:r.cityRows,ranked:r.ranked,query:q,citiesFacet:buildCatalogCitiesFacet(r.nationalRows,q)})};
const stable=(r:any)=>JSON.stringify({...r,generatedAt:null});
const stat=(v:number[])=>{let x=[...v].sort((a,b)=>a-b);return{n:x.length,p50:+x[Math.floor(x.length*.5)].toFixed(3),p95:+x[Math.min(x.length-1,Math.floor(x.length*.95))].toFixed(3)}};
const rows=[];let parityCount=0,failed=0;const allA:number[]=[],allB:number[]=[];
for(const spec of cases){
 const a:number[]=[],b:number[]=[],mismatch:number[]=[];
 for(let i=0;i<spec.queries.length;i++){const q=spec.queries[i];if(stable(await base(q))===stable(scoped(q)))parityCount++;else{failed++;mismatch.push(i)}}
 // Three repeats per query in balanced order; warm exact query first above.
 for(let round=0;round<3;round++)for(const q of spec.queries){if(round%2===0){let t=performance.now();await base(q);a.push(performance.now()-t);t=performance.now();scoped(q);b.push(performance.now()-t)}else{let t=performance.now();scoped(q);b.push(performance.now()-t);t=performance.now();await base(q);a.push(performance.now()-t)}}
 allA.push(...a);allB.push(...b);
 rows.push({axis:spec.axis,key:spec.key,city:spec.city,national:spec.national,cityCount:spec.cityCount,passes:spec.queries.length-mismatch.length,tests:spec.queries.length,mismatch,base:stat(a),scoped:stat(b)});
}
const report={snapshotSHA256:crypto.createHash('sha256').update(bytes).digest('hex'),builtAt:new Date(snap.builtAt).toISOString(),snapshotBytes:bytes.length,rawRows:snap.sessions.length,visibleRows:visible.length,primaryCitySlugCount:new Set(visible.map(x=>x.citySlug).filter(Boolean)).size,cityLookupSlugs:p.canonicalCityKeys.length,cityAliasKeys:p.cityIndex.size,primaryBuckets:Object.fromEntries([...p.primaryBuckets].map(([k,v])=>[k,v.length])),fallbackTaxonomyReviewOnly:fallback,categoryKeys:p.categoryIndex.size,categoryAliasMembershipChecks:p.categoryIndex.size,landingKeys:p.landingIndex.size,referenceBytes:Buffer.byteLength(refJson),referenceSHA256:crypto.createHash('sha256').update(refJson).digest('hex'),prepareMs:+prepareMs.toFixed(3),parityCount,failed,allBase:stat(allA),allScoped:stat(allB),rows,scope:'in-process frozen public catalog; independent native cut/DB/HTTP/WEB/release not covered; no production',note:'primary buckets disjoint; query types and landings intentionally overlap by ID; no taxonomy reclassification applied'};
fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({...report,rows:rows.map(r=>({axis:r.axis,key:r.key,city:r.city,national:r.national,cityCount:r.cityCount,pass:r.passes+'/'+r.tests,p50:r.base.p50+' -> '+r.scoped.p50,p95:r.base.p95+' -> '+r.scoped.p95}))},null,2));if(failed)process.exitCode=1;