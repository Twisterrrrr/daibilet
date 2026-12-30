import type {Metadata} from 'next';
import {notFound} from 'next/navigation';
import {cache} from 'react';
import {loadEventDto} from '@/server/cached-event-data';
import {resolveTypedEventReview} from '@/lib/typed-pdp-review';
import {isCityFirstUrlMode} from '@/lib/routes';
import EventDetailPage,{generateMetadata as legacyMetadata} from '../../../../events/[slug]/page';

export const dynamic='force-dynamic';
type Props={params:Promise<{segment:string;eventType:string;slug:string}>};
const load=cache(async(city:string,type:string,slug:string)=>{
 if(process.env.DAIBILET_TYPED_PDP_REVIEW!=='1'||!isCityFirstUrlMode())notFound();
 const loaded=await loadEventDto(slug);
 if(loaded.kind==='unavailable')throw loaded.error;
 if(loaded.kind!=='ok'||!resolveTypedEventReview(city,type,slug,loaded.payload))notFound();
 return {params:Promise.resolve({slug})};
});
async function scope({params}:Props){const {segment,eventType,slug}=await params;return load(segment,eventType,slug);}
export async function generateMetadata(props:Props):Promise<Metadata>{
 return {...await legacyMetadata(await scope(props)),robots:{index:false,follow:true}};
}
export default async function TypedEventReview(props:Props){return EventDetailPage(await scope(props));}
