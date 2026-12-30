import test from 'node:test';
import assert from 'node:assert/strict';
import { assertApprovedCityFirstParity } from './project-cityfirst-admission.mts';
const cut = (row = {}, place = {}) => ({sessions:[{id:'E1',...row}],placesV1:{cities:{a:{cards:[{row:{id:'P1',...place}}]}}}});
const gate = (source, projected) => assertApprovedCityFirstParity(source, projected);
test('approved media cannot silently disappear even after transport media validation', () => {
  assert.throws(() => gate(cut({imageUrl:'/images/a.webp'}),cut({imageUrl:null})), /CURRENT_MEDIA_AUTHORITY_HOLD/);
  assert.throws(() => gate(cut({}, {heroImageUrl:'/images/b.webp'}),cut({}, {heroImageUrl:null})), /CURRENT_MEDIA_AUTHORITY_HOLD/);
});
test('approved widgets and slot actions cannot silently disappear', () => {
  for (const field of ['widgetPayload','widgetProvider','purchaseUrl','widgetUrl','deeplinkUrl','purchaseMode','purchaseProvider','purchaseUrlSource','purchaseReady']) {
    assert.throws(() => gate(cut({[field]:field==='purchaseReady'?true:'binding'}), cut()), /COMMERCIAL_ACTION_HOLD/);
  }
  assert.throws(() => gate(cut({upcomingSlots:[{purchaseUrl:'binding'}]}),cut({upcomingSlots:[{}]})), /COMMERCIAL_ACTION_HOLD/);
});
test('existing exact manual redirect and absent fields retain parity without new authority', () => {
  const row={offerSourceCode:'MANUAL',purchaseMode:'redirect',purchaseUrl:'https://example.com/ticket',purchaseReady:true};
  assert.doesNotThrow(() => gate(cut(row),cut({...row,imageUrl:null}, {heroImageUrl:null})));
});
test('identity mismatch does not allow a projected object to mask loss', () => {
  assert.throws(() => gate(cut(),cut({id:'E2'})), /APPROVED_CUT_IDENTITY_HOLD/);
  assert.throws(() => gate(cut(),cut({}, {id:'P2'})), /APPROVED_CUT_IDENTITY_HOLD/);
});