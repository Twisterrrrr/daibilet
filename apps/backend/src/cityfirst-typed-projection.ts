/** Prepared reference-only city/category/landing indexes for the existing catalog generation.
 * No second pointer, no external I/O, no writes. Keep source order and stable identities.
 * Runtime admission must bind the published index to the same approved native cut.
 */
import { EVENT_CATALOG_TAXONOMY } from './catalog-taxonomy.js';
import { pickCatalogSubcategories } from './public-catalog.mapper.js';
import type { PublicSessionDto } from './types/public.js';
import type { PublicCatalogQuery } from './types/schemas.js';

type Predicate = (row: PublicSessionDto, query: PublicCatalogQuery) => boolean;
type RefMap = ReadonlyMap<string, readonly string[]>;
type MutableRefMap = Map<string, string[]>;
const normalize = (v: unknown) => String(v ?? '').trim();
function push(m: MutableRefMap, key: string, id: string) { if(!key)return;let a=m.get(key);if(!a){a=[];m.set(key,a)}a.push(id) }
const intersection=(a:readonly string[],b:readonly string[])=>{const set=new Set(b);return a.filter(x=>set.has(x))};
function distinct(values: string[]){return [...new Set(values.filter(Boolean))].sort()}
export interface TypedCityProjection {
  schemaVersion: 1;
  byId: ReadonlyMap<string, PublicSessionDto>;
  canonicalCityKeys: readonly string[];
  cityIndex: RefMap;
  categoryIndex: RefMap;
  landingIndex: RefMap;
  primaryBuckets: RefMap;
  cityCategory: ReadonlyMap<string, RefMap>;
  cityLanding: ReadonlyMap<string, RefMap>;
}
export function prepareTypedCityProjection(rows:readonly PublicSessionDto[], match:Predicate):TypedCityProjection {
 const byId=new Map<string,PublicSessionDto>(),cityIndex:MutableRefMap=new Map(),categoryIndex:MutableRefMap=new Map(),landingIndex:MutableRefMap=new Map(),primaryBuckets:MutableRefMap=new Map();
 const canonicalCityKeys=distinct(rows.flatMap(r=>[normalize(r.citySlug).toLowerCase(),normalize(r.sourceCitySlug).toLowerCase()]));
 const cityCategory=new Map<string,MutableRefMap>(),cityLanding=new Map<string,MutableRefMap>();
 const cross=(m:Map<string,MutableRefMap>,city:string,key:string,id:string)=>{let perCity=m.get(city);if(!perCity){perCity=new Map();m.set(city,perCity)}push(perCity,key,id)};
 const taxonomy=new Set(EVENT_CATALOG_TAXONOMY.map(n=>n.slug));
 for(const row of rows) {
  const id=String(row.id);if(!id||byId.has(id))throw Error('duplicate or missing session identity');byId.set(id,row);
  const cities=distinct([normalize(row.city),normalize(row.destination),normalize(row.citySlug).toLowerCase(),normalize(row.sourceCitySlug).toLowerCase()]).filter(key=>match(row,{city:key}));
  const categories=distinct([normalize(row.category),normalize(row.catalogCategory?.slug),normalize(row.catalogCategory?.title),normalize(row.catalogSubcategory?.slug),normalize(row.catalogSubcategory?.title),...pickCatalogSubcategories(row)]).filter(key=>match(row,{category:key}));
  const landings=distinct(row.landingSlugs??[]).filter(key=>match(row,{landing:key}));
  for(const key of cities)push(cityIndex,key,id);
  for(const key of categories){push(categoryIndex,key,id);for(const city of cities)cross(cityCategory,city,key,id)}
  for(const key of landings){push(landingIndex,key,id);for(const city of cities)cross(cityLanding,city,key,id)}
  const primary=normalize(row.catalogSubcategory?.slug);
  push(primaryBuckets,taxonomy.has(primary)?primary:'unclassified',id);
 }
 return {schemaVersion:1,byId,canonicalCityKeys,cityIndex,categoryIndex,landingIndex,primaryBuckets,cityCategory,cityLanding};
}
export function selectTypedProjection(p:TypedCityProjection,q:PublicCatalogQuery,match:Predicate){
 if(!q.city||q.city==='all'||q.ids?.length||q.from||q.to||q.refresh===1)throw Error('unsupported projection query');
 const cityKey=p.cityIndex.has(q.city)?q.city:q.city.trim().toLowerCase(),cityRefs=p.cityIndex.get(cityKey)??[];
 const category=q.category&&q.category!=='all'?q.category:undefined,landing=q.landing&&q.landing!=='all'?q.landing:undefined;
 let refs=cityRefs;
 if(category)refs=p.cityCategory.get(cityKey)?.get(category)??[];
 if(landing)refs=category?intersection(refs,p.cityLanding.get(cityKey)?.get(landing)??[]):p.cityLanding.get(cityKey)?.get(landing)??[];
 let national=category?(p.categoryIndex.get(category)??[]):landing?(p.landingIndex.get(landing)??[]):[...p.byId.keys()];
 if(category&&landing)national=intersection(national,p.landingIndex.get(landing)??[]);
 const resolve=(ids:readonly string[])=>ids.map(id=>{const r=p.byId.get(id);if(!r)throw Error('dangling reference');return r});
 return { cityRows:resolve(cityRefs), ranked:resolve(refs).filter(r=>match(r,q)), nationalRows:resolve(national), selectedIds:refs };
}
export function serializeProjectionReferences(p:TypedCityProjection){
 const flat=(m:RefMap)=>Object.fromEntries(m);
 const nested=(m:ReadonlyMap<string,RefMap>)=>Object.fromEntries([...m].map(([k,v])=>[k,flat(v)]));
 return {schemaVersion:p.schemaVersion,city:flat(p.cityIndex),category:flat(p.categoryIndex),landing:flat(p.landingIndex),primary:flat(p.primaryBuckets),cityCategory:nested(p.cityCategory),cityLanding:nested(p.cityLanding)};
}
export type SerializedTypedCityProjection = ReturnType<typeof serializeProjectionReferences>;
/** Rebuild only at generation admission, compare complete ordered reference maps, never per request. */
export function hydrateVerifiedTypedCityProjection(rows:readonly PublicSessionDto[],raw:unknown,match:Predicate):TypedCityProjection {
 if(!raw||typeof raw!=='object')throw Error('missing typed projection');
 const expected=prepareTypedCityProjection(rows,match);
 const canonical=(v:unknown):unknown=>{
  if(Array.isArray(v))return v.map(canonical);
  if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,canonical(x)]));
  return v;
 };
 if(JSON.stringify(canonical(serializeProjectionReferences(expected)))!==JSON.stringify(canonical(raw)))throw Error('typed projection does not match generation rows');
 return expected;
}
export function supportsTypedProjection(q:PublicCatalogQuery):boolean{
 return Boolean(q.city&&q.city!=='all'&&!q.ids?.length&&!q.from&&!q.to&&q.refresh!==1);
}