import type { Metadata } from 'next';
import Link from 'next/link';
import { cache } from 'react';
import { notFound } from 'next/navigation';
import { placeRouteFilters, type PlaceRouteType } from '@daibilet/contracts/place-route-filters';
import { SiteLayout } from '@/components/SiteLayout';
import { cityPlacesCatalogHref } from '@/lib/catalog-url';
import { cityHref, cityLookupSlug, canonicalCitySlug, isCityFirstUrlMode, venueHref } from '@/lib/routes';
import { isCityFirstLegacyRouteSlug } from '@/lib/city-first-route-slugs';
import { matchDestination } from '@/lib/selected-city';
import { getCachedDestinations, getCachedVenuesCatalog } from '@/server/cached-public-surfaces';
import { mapVenueCatalogFeedPage, VENUE_CATALOG_PAGE_SIZE } from '@/lib/venue-catalog-feed';

export const revalidate = 300;
type Props = {
  params: Promise<{segment: string; placeType: string}>;
  searchParams: Promise<{page?: string | string[]}>;
};
const labels: Record<PlaceRouteType, string> = {
  museums:'Музеи и галереи',theatres:'Театры','concert-halls':'Концертные залы',
  parks:'Парки и сады',landmarks:'Достопримечательности',temples:'Храмы и монастыри',
  'art-spaces':'Арт-пространства','bar-restaurants':'Бары и рестораны',clubs:'Клубы',
  venues:'Событийные площадки',entertainment:'Развлечения',walks:'Места для прогулок',transport:'Точки отправления',
};
const queryPage = (raw?: string|string[]) => {
  const n=Number(Array.isArray(raw)?raw[0]:raw);
  return Number.isInteger(n)&&n>1?Math.min(n,1000):1;
};
const load = cache(async (segment:string, type:string, pageNumber:number) => {
  // Review routes only; do not change production SEO or legacy canonicals on this path.
  if(process.env.DAIBILET_TYPED_PLACES_ROUTE_REVIEW!=='1'||!isCityFirstUrlMode()||
    !isCityFirstLegacyRouteSlug(segment)||!Object.hasOwn(placeRouteFilters,type))notFound();
  const {destinations}=await getCachedDestinations();
  const city=matchDestination(destinations,cityLookupSlug(segment));
  if(!city||city.type!=='city')notFound();
  const [typeFilter,subtypeFilter]=placeRouteFilters[type as PlaceRouteType];
  const citySlug=city.slug||city.sourceSlug||'';
  const parent=cityPlacesCatalogHref(citySlug);
  const path='/'+canonicalCitySlug(segment)+'/places/'+type;
  const page=mapVenueCatalogFeedPage(await getCachedVenuesCatalog('all',{
    city:citySlug,type:typeFilter,subtype:subtypeFilter,page:pageNumber,limit:VENUE_CATALOG_PAGE_SIZE,counts:false,retries:1,
  }));
  const last=Math.max(1,Math.ceil(page.total/page.limit));
  if(!page.total||pageNumber>last)notFound();
  return {city,parent,path,page,last,label:labels[type as PlaceRouteType]};
});
async function scope(props:Props){
  const {segment,placeType}=await props.params;
  const number=queryPage((await props.searchParams).page);
  return {...await load(segment,placeType,number),number};
}
export async function generateMetadata(props:Props):Promise<Metadata>{
  const x=await scope(props);
  // 0 -> actual 404; 1-2 -> parent canonical; 3+ -> self canonical, but review
  // remains noindex until independently verified PDP targets and sitemap switch.
  return {title:x.label+': '+x.city.name,alternates:{canonical:x.page.total<3?x.parent:x.path},robots:{index:false,follow:true}};
}
export default async function CityPlacesTypePage(props:Props){
  const x=await scope(props);
  const href=(n:number)=>x.path+(n>1?'?page='+n:'');
  return <SiteLayout><main className="container-page py-10">
    <nav aria-label="Хлебные крошки" className="text-sm text-slate-600"><Link href="/">Главная</Link> → <Link href={cityHref(x.city)}>{x.city.name}</Link> → <Link href={x.parent}>Места</Link> → {x.label}</nav>
    <h1 className="mt-5 font-display text-3xl font-bold">{x.label}: {x.city.name}</h1>
    <p className="mt-2 text-slate-600">Показано {x.page.venues.length} из {x.page.total}</p>
    <ul className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{x.page.venues.map(v=><li key={v.id}><Link className="block rounded-xl border p-5" href={venueHref(v)}>{v.name}</Link></li>)}</ul>
    <nav className="mt-8 flex justify-between">{x.number>1?<Link href={href(x.number-1)}>Предыдущая</Link>:<span/>}{x.number<x.last?<Link href={href(x.number+1)}>Следующая</Link>:<span/>}</nav>
  </main></SiteLayout>;
}
