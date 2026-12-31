import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogOfferIdentity,canonicalTcOfferUrl,type CatalogOfferSelection} from './catalog-offer-identity.js';
const old='https://ticketscloud.org/v1/widgets/common?token=fixture&event=e';
const current=old.replace('ticketscloud.org','ticketscloud.com');
const offer:CatalogOfferSelection={id:'o',eventId:'e',sourceCode:'TICKETSCLOUD',title:'fixture',priceRub:500,oldPriceRub:null,widgetUrl:old,deeplinkUrl:null};
test('only the exact old TC widget origin canonicalizes, with byte-identical query',()=>{
 assert.equal(canonicalTcOfferUrl('TICKETSCLOUD',old),current);
 assert.equal(catalogOfferIdentity('e',offer).sha256,catalogOfferIdentity('e',{...offer,widgetUrl:current}).sha256);
 for(const other of [old.replace('fixture','different'),old.replace('event=e','event=x'),old.replace('ticketscloud.org','ticketscloud.org.evil'),old.replace('/common?','/not-common?')])
   assert.notEqual(catalogOfferIdentity('e',{...offer,widgetUrl:other}).sha256,catalogOfferIdentity('e',offer).sha256);
 assert.equal(canonicalTcOfferUrl('TEPLOHOD',old),old);
 assert.equal(canonicalTcOfferUrl('TICKETSCLOUD',null),null);
});
