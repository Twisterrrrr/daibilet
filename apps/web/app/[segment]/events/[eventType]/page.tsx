import type {Metadata} from 'next';
import {notFound} from 'next/navigation';
import {cache} from 'react';
import {SiteLayout} from '@/components/SiteLayout';
import {EventsCatalogSsrFallback} from '@/components/EventsCatalogSsrFallback';
import {buildLandingMetadata,LandingRoutePage} from '@/server/landing-route-page';
import {loadCityDto} from '@/server/cached-city-data';
import {getCachedCatalog} from '@/server/cached-catalog-data';
import {parseCatalogPageQuery} from '@/server/catalog-query';
import {canonicalCitySlug,cityLookupSlug,isCityFirstUrlMode} from '@/lib/routes';
import {isCityFirstLegacyRouteSlug} from '@/lib/city-first-route-slugs';
import {eventTypeLabel} from '@/lib/typed-pdp-review';

export const dynamic='force-dynamic';
type Props={params:Promise<{segment:string;eventType:string}>;searchParams:Promise<{page?:string|string[]}>};
const enabled=()=>process.env.NEXT_PUBLIC_DAIBILET_TYPED_PDP_REVIEW==='1'&&isCityFirstUrlMode();
const load=cache(async(city:string,type:string,page:number)=>{
 const label=eventTypeLabel(type);
 if(!label||!isCityFirstLegacyRouteSlug(city)||canonicalCitySlug(city)!==city)notFound();
 const loaded=await loadCityDto(cityLookupSlug(city));
 if(loaded.kind==='unavailable')throw new Error('City catalogue temporarily unavailable');
 if(loaded.kind!=='ok'||loaded.payload.city.type!=='city')notFound();
 const result=await getCachedCatalog(parseCatalogPageQuery({city:loaded.payload.city.slug||cityLookupSlug(city),category:type,page:String(page)}));
 if(!result.total||page>Math.max(1,Math.ceil(result.total/result.limit)))notFound();
 const path='/'+city+'/events/'+type;
 return {label,city:loaded.payload.city,path,result};
});
async function scope({params,searchParams}:Props){
 const {segment,eventType}=await params;
 const raw=(await searchParams).page,n=Number(Array.isArray(raw)?raw[0]:raw);
 return load(segment,eventType,Number.isInteger(n)&&n>1?Math.min(n,1000):1);
}
export async function generateMetadata(props:Props):Promise<Metadata>{
 const {segment,eventType}=await props.params;
 if(!enabled()||!eventTypeLabel(eventType))return buildLandingMetadata('/'+segment+'/events/'+eventType);
 const view=await scope(props);
 return {title:view.label+': '+view.city.name,alternates:{canonical:'/'+segment+'/events'},robots:{index:false,follow:true}};
}
export default async function CityTypedEventList(props:Props){
 const {segment,eventType}=await props.params;
 if(!enabled()||!eventTypeLabel(eventType))return LandingRoutePage({pathname:'/'+segment+'/events/'+eventType});
 const view=await scope(props);
 return <SiteLayout><main className="container-page py-6"><h1 className="text-3xl font-bold">{view.label}: {view.city.name}</h1><EventsCatalogSsrFallback catalog={view.result} basePath={view.path}/></main></SiteLayout>;
}
