import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {verifyCatalogMedia, verifyCurrentCatalogMedia} from './review-catalog-media.mts';
const sharp=createRequire(new URL('../../apps/web/package.json',import.meta.url))('sharp');
const body=await sharp({create:{width:2,height:2,channels:3,background:'#223344'}}).png().toBuffer();
const sha256=createHash('sha256').update(body).digest('hex');
const asset={sha256,mime:'image/png',bytes:body.length};
const cutDigest='a'.repeat(64), generation='b'.repeat(64), now=100;
const dto={sessions:[{id:'E',imageUrl:'/images/event.png'}]};
const binding={role:'event-cover',objectId:'E',url:'/images/event.png',assetId:'asset-1',status:'ACCEPTED',rights:'ACTIVE',license:'fixture',attribution:'fixture',original:asset,delivery:asset};
const review={cutDigest,bindings:[binding]} as any;
const authority={cutDigest,generation,observedAt:90,validUntil:110,bindings:[binding]} as any;
const verify=(a=authority, actual=body, pinned=generation)=>verifyCurrentCatalogMedia(dto,cutDigest,review,a,pinned,now,async()=>actual);
test('current independent exact binding and served bytes pass after actual reviewed image decode',async()=>{
  await verifyCatalogMedia(dto,cutDigest,review,async()=>body);
  await assert.doesNotReject(()=>verify());
});
test('wrong generation, stale/revoked authority and wrong cut fail closed',async()=>{
  await assert.rejects(()=>verify(authority,body,'c'.repeat(64)),/CURRENT_MEDIA_AUTHORITY_HOLD/);
  await assert.rejects(()=>verify({...authority,validUntil:now}),/CURRENT_MEDIA_AUTHORITY_HOLD/);
  await assert.rejects(()=>verify({...authority,cutDigest:'d'.repeat(64)}),/CURRENT_MEDIA_AUTHORITY_HOLD/);
  await assert.rejects(()=>verify({...authority,bindings:[{...binding,rights:'REVOKED'}]}),/CURRENT_MEDIA_BINDING_HOLD/);
});
test('different object/role/url, extra binding, or changing rendition is rejected',async()=>{
  for(const fields of [{objectId:'X'},{role:'place-hero'},{url:'/images/other.png'},{delivery:{...asset,sha256:'c'.repeat(64)}}])
    await assert.rejects(()=>verify({...authority,bindings:[{...binding,...fields}]}),/CURRENT_MEDIA_BINDING_HOLD/);
  await assert.rejects(()=>verify({...authority,bindings:[binding,binding]}),/CURRENT_MEDIA_BINDING_HOLD/);
});
test('current served rendition corruption or disappearance is rejected',async()=>{
  await assert.rejects(()=>verify(authority,Buffer.from('wrong-rendition-fixture!')),/CURRENT_MEDIA_SERVED_ASSET_HOLD/);
  await assert.rejects(()=>verifyCurrentCatalogMedia(dto,cutDigest,review,authority,generation,now,async()=>{throw Error('missing')}),/CURRENT_MEDIA_SERVED_ASSET_HOLD/);
});