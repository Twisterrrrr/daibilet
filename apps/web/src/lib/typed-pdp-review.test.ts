import assert from 'node:assert/strict';
import test from 'node:test';
import type {PublicEventPageDto,PublicVenueDto} from '@daibilet/contracts/public';
import {resolveTypedPlaceReview,resolveTypedEventReview,primaryPlaceReviewType} from './typed-pdp-review';

const place={id:'place-01',slug:'museum-fixture',citySlug:'moskva',pageStatus:'PUBLISHED',placeType:'museum',placeSubtype:'museum'} as PublicVenueDto;
const event={event:{citySlug:'moskva',catalogSubcategory:{slug:'concerts'}},eventPageRoute:{id:'page-01',published:true,slug:'concert-fixture'},eventPage:{slug:'concert-fixture'}} as PublicEventPageDto;
test('typed review place preserves exact ID, city and primary taxonomy',()=>{
 assert.deepEqual(resolveTypedPlaceReview('moscow','museums',place.slug!,place),{id:'place-01',slug:'museum-fixture',path:'/moscow/places/museums/museum-fixture'});
 for(const x of [['moskva','museums','museum-fixture'],['moscow','art-spaces','museum-fixture'],['moscow','museums','wrong-slug'],['kazan','museums','museum-fixture']])assert.equal(resolveTypedPlaceReview(x[0]!,x[1]!,x[2]!,place),null);
 assert.equal(resolveTypedPlaceReview('moscow','museums',place.slug!,{...place,pageStatus:'DRAFT'}),null);
 assert.equal(primaryPlaceReviewType({...place,placeSubtype:'gallery'}),null);
 assert.equal(primaryPlaceReviewType({...place,placeType:'urban',placeSubtype:'square'}),null);
 assert.equal(primaryPlaceReviewType({...place,placeType:'venue',placeSubtype:'club'}),'clubs');
});
test('typed event requires published stable EventPage identity, not physical slot',()=>{
 assert.deepEqual(resolveTypedEventReview('moscow','concerts','concert-fixture',event),{id:'page-01',slug:'concert-fixture',path:'/moscow/events/concerts/concert-fixture'});
 assert.equal(resolveTypedEventReview('moscow','concerts','slot-001',event),null);
 assert.equal(resolveTypedEventReview('moscow','performances','concert-fixture',event),null);
 assert.equal(resolveTypedEventReview('kazan','concerts','concert-fixture',event),null);
 assert.equal(resolveTypedEventReview('moscow','concerts','concert-fixture',{...event,eventPageRoute:{...event.eventPageRoute!,id:undefined}}),null);
 assert.equal(resolveTypedEventReview('moscow','concerts','concert-fixture',{...event,eventPageRoute:{...event.eventPageRoute!,historicalAlias:true}}),null);
 assert.equal(resolveTypedEventReview('moscow','concerts','concert-fixture',{...event,eventPageRoute:{...event.eventPageRoute!,published:false}}),null);
 assert.equal(resolveTypedEventReview('moscow','concerts','concert-fixture',{...event,seoImportPending:true}),null);
});
