import type {Metadata} from 'next';
import {notFound} from 'next/navigation';
import {cache} from 'react';
import {getCachedPublicVenueDto} from '@/server/cached-venue-data';
import {VenueDetailPage,generateVenueDetailMetadata,resolveVenueRouteFamily} from '@/components/VenuePages';
import {resolveTypedPlaceReview} from '@/lib/typed-pdp-review';
import {isCityFirstUrlMode} from '@/lib/routes';

export const dynamic='force-dynamic';
type Props={params:Promise<{segment:string;placeType:string;slug:string}>};
const load=cache(async(city:string,type:string,slug:string)=>{
 if(process.env.DAIBILET_TYPED_PDP_REVIEW!=='1'||!isCityFirstUrlMode())notFound();
 const dto=await getCachedPublicVenueDto(slug);
 if(!dto?.venue||!resolveTypedPlaceReview(city,type,slug,dto.venue))notFound();
 return {slug,routeFamily:resolveVenueRouteFamily(dto.venue)};
});
async function scope({params}:Props){const {segment,placeType,slug}=await params;return load(segment,placeType,slug);}
export async function generateMetadata(props:Props):Promise<Metadata>{
 const {slug}=await scope(props);
 return {...await generateVenueDetailMetadata(slug),robots:{index:false,follow:true}};
}
export default async function TypedPlaceReview(props:Props){return VenueDetailPage(await scope(props));}
