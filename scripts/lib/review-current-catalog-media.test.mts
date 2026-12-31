import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {assertProviderMediaSource,verifyCatalogMedia, verifyCurrentCatalogMedia} from './review-catalog-media.mts';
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
const providerUrl='https://ticketscloud-prod.storage.yandexcloud.net:443/production/image/2026-12/abcdef.jpg?versionId=revision-1';
const direct={kind:'PROVIDER_URL',provider:'TICKETSCLOUD',role:'event-cover',objectId:'TC',url:providerUrl,
 status:'ACCEPTED',rights:'ACTIVE',use:'DIRECT_DISPLAY_ONLY',permissionRef:'fixture-direct-display-contract',
 sourceRunId:'sync_tc_fixture',sourceEventId:'TC',acquisitionSha256:'f'.repeat(64),verifiedAt:90,validUntil:120} as const;
const tcDto={sessions:[{id:'TC',imageUrl:providerUrl,offerSourceCode:'TICKETSCLOUD'}]};
const tcReview={cutDigest,bindings:[],providerUrls:[direct]};
const tcAuthority={cutDigest,generation,observedAt:90,validUntil:110,bindings:[],providerUrls:[direct]};
const noFetch=async()=>{throw Error('must never fetch provider content')};
const tcProof=[{source:'ticketscloud',runId:direct.sourceRunId,acquisitionSha256:direct.acquisitionSha256,status:'SUCCESS',complete:true,mode:'FULL',rejected:0,sourceCount:1,importedCount:1,finishedAt:85}];
test('direct provider URL passes only via exact protected source and current authority without binary reads',async()=>{
 assert.doesNotThrow(()=>assertProviderMediaSource(tcReview,tcProof,95));
 await verifyCatalogMedia(tcDto,cutDigest,tcReview,noFetch,100);
 await verifyCurrentCatalogMedia(tcDto,cutDigest,tcReview,tcAuthority,generation,100,noFetch);
});
test('direct provider URL refuses foreign host, roles, permissions, rehosting, expiry, mismatched source',async()=>{
 for(const overrides of [
  {provider:'TEPLOHOD'}, {sourceEventId:'foreign'}, {role:'place-hero'}, {permissionRef:''}, {rights:'REVOKED'}, {use:'COPY'}, {validUntil:100},
  {original:asset}, {delivery:asset}
 ]) await assert.rejects(()=>verifyCatalogMedia(tcDto,cutDigest,{...tcReview,providerUrls:[{...direct,...overrides}]} as any,noFetch,100),/MEDIA_PROVIDER_URL_HOLD|MEDIA_BINDING_HOLD/);
 for(const url of [providerUrl.replace('ticketscloud-prod.storage.yandexcloud.net','ticketscloud-prod.storage.yandexcloud.net.example.org'),
  providerUrl.replace('https://','http://'),providerUrl.replace(':443',':8443'),providerUrl.replace('versionId','token'),
  providerUrl.replace('abcdef.jpg','%2e%2e/abcdef.jpg')])
   await assert.rejects(()=>verifyCatalogMedia({sessions:[{...tcDto.sessions[0],imageUrl:url}]},cutDigest,{...tcReview,providerUrls:[{...direct,url}]},noFetch,100),/MEDIA_PROVIDER_URL_HOLD/);
 assert.throws(()=>assertProviderMediaSource(tcReview,[{...tcProof[0],acquisitionSha256:'0'.repeat(64)}],95),/MEDIA_PROVIDER_SOURCE_HOLD/);
 await assert.rejects(()=>verifyCatalogMedia({sessions:[{...tcDto.sessions[0],offerSourceCode:'TEPLOHOD'}]},cutDigest,tcReview,noFetch,100),/MEDIA_PROVIDER_URL_HOLD/);
});
test('current independent permission revocation or source drift denies direct provider URL',async()=>{
 for(const overrides of [{rights:'REVOKED'},{permissionRef:'changed'},{sourceRunId:'other'},{validUntil:100}])
  await assert.rejects(()=>verifyCurrentCatalogMedia(tcDto,cutDigest,tcReview,{...tcAuthority,providerUrls:[{...direct,...overrides}]} as any,generation,100,noFetch),/MEDIA_PROVIDER_URL_HOLD|CURRENT_MEDIA_PROVIDER_URL_HOLD/);
 await assert.rejects(()=>verifyCurrentCatalogMedia(tcDto,cutDigest,tcReview,{...tcAuthority,providerUrls:[]},generation,100,noFetch),/CURRENT_MEDIA_BINDING_HOLD/);
});
