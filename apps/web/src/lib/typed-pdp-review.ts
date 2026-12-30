import type { PublicEventPageDto,PublicVenueDto } from '@daibilet/contracts/public';
import { canonicalCitySlug } from './routes';
import { isCityFirstLegacyRouteSlug } from './city-first-route-slugs';

/** Primary route type is narrower than overlapping list facets.
 * Unclassified and ambiguous records retain their current public URL. */
const eventTypes=new Set(['concerts','performances','shows','festivals','exhibitions','museums','excursions','entertainment','active-leisure']);
const slugPattern=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function primaryPlaceReviewType(place:Pick<PublicVenueDto,'placeType'|'placeSubtype'>):string|null{
  const t=String(place.placeType||'').toLowerCase(),s=String(place.placeSubtype||'').toLowerCase();
  switch(t){
    case 'museum': return s==='gallery'?null:'museums';
    case 'theatre': return ['concert_hall','philharmonic'].includes(s)?'concert-halls':s==='theatre'?'theatres':null;
    case 'nature': return ['park','garden'].includes(s)?'parks':null;
    case 'architecture': case 'monument': return 'landmarks';
    case 'religion': return 'temples';
    case 'food': return ['restaurant','cafe','bar'].includes(s)?'bar-restaurants':null;
    case 'urban': return ['street','embankment','district'].includes(s)?'walks':null;
    case 'transport': return ['pier','river_terminal','sea_terminal','marina','railway_station','airport','bus_station'].includes(s)?'transport':null;
    case 'entertainment': return ['amusement_park','zoo','water_park','quest','circus','cinema','planetarium','aquarium'].includes(s)?'entertainment':null;
    case 'venue': return s==='club'?'clubs':s==='concert_hall'?'concert-halls':s==='exhibition_hall'?'art-spaces':['stadium','arena'].includes(s)?'venues':null;
    default:return null;
  }
}
function exactCity(expected:string,actual?:string|null){
  return Boolean(actual&&isCityFirstLegacyRouteSlug(expected)&&canonicalCitySlug(expected)===expected&&canonicalCitySlug(actual)===expected);
}
export function resolveTypedPlaceReview(city:string,type:string,slug:string,place:PublicVenueDto){
  if(!slugPattern.test(slug)||!place.id||place.slug!==slug||String(place.pageStatus).toUpperCase()!=='PUBLISHED'||!exactCity(city,place.citySlug)||primaryPlaceReviewType(place)!==type)return null;
  return {id:place.id,slug,path:'/'+city+'/places/'+type+'/'+slug};
}
export function resolveTypedEventReview(city:string,type:string,slug:string,payload:PublicEventPageDto){
  const route=payload.eventPageRoute,event=payload.event;
  if(!slugPattern.test(slug)||!eventTypes.has(type)||!route?.id||!route.published||route.historicalAlias||route.slug!==slug||payload.eventPage?.slug!==slug||payload.seoImportPending||!exactCity(city,event.citySlug||event.sourceCitySlug)||event.catalogSubcategory?.slug!==type)return null;
  return {id:route.id,slug,path:'/'+city+'/events/'+type+'/'+slug};
}
const eventTypeLabels:Record<string,string>={
 concerts:'Концерты',performances:'Спектакли',shows:'Шоу',festivals:'Фестивали',exhibitions:'Выставки',museums:'Музеи',excursions:'Экскурсии',entertainment:'Развлечения','active-leisure':'Активный отдых'
};
export function eventTypeLabel(type?:string|null):string|null{return type&&Object.hasOwn(eventTypeLabels,type)?eventTypeLabels[type]!:null;}
