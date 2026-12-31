import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveVenueHeroImage,resolveEditorialVenueCover,lookupEditorialPlaceImage,resolveDayRouteStopImage} from './city-place-images.ts';
import {resolveVenueShareImage} from './city-place-images-server.ts';
import {applyVenueEditorialOverlay,resolveVenueGalleryImages} from './venue-editorial-content.ts';
import {venueCardImageUrl,venueCardImageFallbacks} from './venue-card-image.ts';
test('strict TC staging never resurrects unapproved place media from slug maps, DTOs, gallery or OG',()=>{
 const old=process.env.NEXT_PUBLIC_DAIBILET_MEDIA_POLICY;
 process.env.NEXT_PUBLIC_DAIBILET_MEDIA_POLICY='TC_DIRECT_EVENTS_ONLY';
 try{
  const slug='ryazan-ryazanskiy-kreml',raw='https://api.teplohod.info/v1/image?item=wrong';
  assert.equal(resolveVenueHeroImage(slug,raw),null);
  assert.equal(resolveVenueHeroImage(slug,null),null);
  assert.equal(resolveEditorialVenueCover(slug),null);
  assert.equal(lookupEditorialPlaceImage(slug),null);
  assert.equal(resolveDayRouteStopImage({slug,imageUrl:raw}),null);
  assert.equal(resolveVenueShareImage(slug,raw),null);
  assert.equal(venueCardImageUrl(raw),null);
  assert.deepEqual(venueCardImageFallbacks(raw),[]);
  const v=applyVenueEditorialOverlay({id:'a',slug:'unmapped-venue',heroImageUrl:raw,name:'same'} as any);
  assert.equal(v.heroImageUrl,null);assert.equal(v.name,'same');
  assert.deepEqual(resolveVenueGalleryImages({slug:'erarta',heroImageUrl:raw}),[]);
 }finally{if(old===undefined)delete process.env.NEXT_PUBLIC_DAIBILET_MEDIA_POLICY;else process.env.NEXT_PUBLIC_DAIBILET_MEDIA_POLICY=old;}
});
