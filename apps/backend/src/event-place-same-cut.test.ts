import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareEventPlaceSameCut, readEventIdsForPlaceSameCut, type EventPlacesPin } from './event-place-same-cut.js';
import type { PublicSessionDto, PublicVenueDto } from './types/public.js';

test('same-cut crosslinks use exact IDs in both directions, hold conflicts and reject stale generation', () => {
  const projection={cities:{a:{cards:[{row:{id:'p1'} as PublicVenueDto}]},b:{cards:[{row:{id:'p2'} as PublicVenueDto}]}}};
  const sessions=[
    {id:'e1',venueId:'p1'},{id:'e2',venueId:'p1'},
    {id:'e3',venueId:'p2'},{id:'conflict',venueId:'p2'},{id:'conflict',venueId:'p1'},
    {id:'unknown-place',venueId:'not-a-place'}
  ] as unknown as PublicSessionDto[];
  let current=true;
  const pin:EventPlacesPin={projection,sessions,coversCity:()=>true,isCurrent:()=>current};
  prepareEventPlaceSameCut(projection,sessions);
  assert.deepEqual(readEventIdsForPlaceSameCut(pin,'p1'),['e1','e2']);
  assert.deepEqual(readEventIdsForPlaceSameCut(pin,'p2'),['e3']);
  assert.deepEqual(readEventIdsForPlaceSameCut(pin,'not-a-place'),[]);
  current=false;
  assert.throws(()=>readEventIdsForPlaceSameCut(pin,'p1'));
});
