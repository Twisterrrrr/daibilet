import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveNumberedHpOfferScope, verifiedExactTcSessionUrl } from './hp-combo-direct-scope.ts';
const ids = [
 ['6afb76f75f0a687088c3c512',3,'6afb73ce756792e7bba9c2e7'],
 ['6aee10d5739d800af6878035',1,'6aee100c76025f72c1fec4e3'],
 ['6afb76b1ed0b8569488a4691',2,'6afb73928ff5a176ef82e2a7'],
 ['6aee1446c82263a430878f05',3,'6aee11c32924ae2967195cc7'],
 ['6afb756d3caa6c5900c3c4b0',1,'6afb72b1f1d6e9269178ac1e'],
 ['6aee11f8291f73eb20877b53',2,'6aee106f6d25914db4ed66ea'],
 ['6acfc2d448ee7d8885f48cf0',3,'6acfc23311a058a3f7ba1c90'],
 ['6afb76a9ed0b8569488a45e9',2,'6afb73928ff5a176ef82e2a7'],
 ['6aee10d2739d800af6877ff5',1,'6aee100c76025f72c1fec4e3'],
 ['6aee197d402fc315ef878da7',5,'6aee1380255802e6eb48f105'],
 ['6aee1a21a960e2628a8792f7',6,'6aee13d7906dbff706435f39'],
] as const;
const fixture = (physical:string, num:number, meta:string) => ({
  venueId: 'venue_683e8e0935b8fc7a60f565d3', cityId: 'city_498817', title: '\u041a\u043e\u043c\u0431\u043e ' + num,
  physicalId: 'evt_' + physical,
  sourceLinks: [{sourceId:'src_ticketscloud', sourceCode:'TICKETSCLOUD', externalId:physical, metaExternalId:meta}],
});
for (const [physical, number, meta] of ids) test('incident physical ' + physical, () => {
  assert.equal(resolveNumberedHpOfferScope(fixture(physical,number,meta))?.allowSameProductFallback,true);
});
const f = fixture(...ids[0]);
test('new physical child of verified product is supported, unknown product only exact own', () => {
  assert.equal(resolveNumberedHpOfferScope(fixture('aaaaaaaaaaaaaaaaaaaaaaaa',3,ids[0][2]))?.allowSameProductFallback,true);
  assert.equal(resolveNumberedHpOfferScope(fixture('aaaaaaaaaaaaaaaaaaaaaaaa',3,'bbbbbbbbbbbbbbbbbbbbbbbb'))?.allowSameProductFallback,false);
  assert.equal(resolveNumberedHpOfferScope({...f,sourceLinks:[...f.sourceLinks,{...f.sourceLinks[0]!,metaExternalId:'bbbbbbbbbbbbbbbbbbbbbbbb'}]})?.allowSameProductFallback,false);
});
test('unrelated combo, ordinary museum event, venue, city, provider and physical identity are excluded', () => {
  for (const patch of [{title:'Kombo with a view'},{title:'\u041a\u043e\u043c\u0431\u043e \u0441\u043e \u0441\u043c\u043e\u0442\u0440\u043e\u0432\u043e\u0439 \u043f\u043b\u043e\u0449\u0430\u0434\u043a\u043e\u0439'},
    {title:'Museum show'},{venueId:'another'},{cityId:'other'},{physicalId:'evt_bbbbbbbbbbbbbbbbbbbbbbbb'},
    {sourceLinks:[{...f.sourceLinks[0]!,sourceCode:'TEPLOHOD'}]}])
    assert.equal(resolveNumberedHpOfferScope({...f,...patch}),null);
});
test('only exact physical TicketsCloud HTTPS widget can be used', () => {
 const id=ids[0][0], valid='https://ticketscloud.org/v1/widgets/common?event='+id;
 assert.equal(verifiedExactTcSessionUrl(id,valid),valid);
 assert.equal(verifiedExactTcSessionUrl(id,'https://ticketscloud.org/?event=wrong',valid),valid);
 for(const url of ['https://ticketscloud.org/other?event='+id,'https://other.example/?event='+id,'https://ticketscloud.org/?event='+id+'&event=wrong','http://ticketscloud.org/?event='+id,'https://name@ticketscloud.org/?event='+id])
   assert.equal(verifiedExactTcSessionUrl(id,url),null);
});
