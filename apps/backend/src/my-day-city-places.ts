import type { PublicVenueDto } from './types/public.js';
// Only the legacy UI adapter still uses template, not the new Place identity.
type PreparedPlaceRow = PublicVenueDto & { cityId?:string|null;citySlug?:string|null;hookFact?:string|null;nextSlot?:string|null;stopEventCount?:number;template?:'location'|'institution';placeType?:string|null;placeSubtype?:string|null };
export function compactMyDayPlace(row:PreparedPlaceRow){
 const {id,slug,name,city,cityId,citySlug,address,latitude,longitude,type,events,hookFact,shortDescription,
  heroImageUrl,nextSlot,metroStation,wayToFind,stopEventCount,placeType,placeSubtype}=row;
 return {id,slug,name,city,cityId,citySlug,address,latitude,longitude,type,placeType,placeSubtype,events,hookFact,shortDescription,
  heroImageUrl,nextSlot,metroStation,wayToFind,stopEventCount,legacyTemplate:row.template};
}
/** Narrow first page, local city search, exact ID/slug hydration. A temporary
 * compatibility cap preserves the existing 500-per-family scenario resolver. */
export function buildMyDayCityPlaces(rows:PreparedPlaceRow[],options:{limit:30|500;query?:string;refs?:string[]}={limit:30}){
 const refs=options.refs?.length?new Set(options.refs):null;
 const q=options.query?.trim().toLocaleLowerCase('ru')||'';
 const selected=rows.filter(r=>refs?refs.has(r.id)||refs.has(r.slug||''):q?[r.name,r.address,r.slug,r.placeType,r.placeSubtype].filter(Boolean).join(' ').toLocaleLowerCase('ru').includes(q):true);
 let page:PreparedPlaceRow[];
 if(refs)page=selected;
 else if(options.limit===500&&!q){
  const count={location:0,institution:0};
  page=selected.filter(r=>r.template&&count[r.template]++<500);
 }else page=selected.slice(0,options.limit);
 return {places:page.map(compactMyDayPlace),total:selected.length,hasMore:page.length<selected.length};
}
