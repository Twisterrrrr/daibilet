import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {prepareApprovedNativeV2Cut} from './approved-native-v2.mts';
import {verifyCatalogMedia,type VerifiedCutMedia} from './review-catalog-media.mts';

const sha=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
const cut='a'.repeat(64),generation='b'.repeat(64),now=100;
const noAuthority={authorityPath:'',authoritySha256:'',generation:'',servingRoot:''};
const bare={sessions:[{id:'E'}],commercialOffers:[{eventId:'E',offerId:null,sha256:null}]};
const noMedia={cutDigest:cut,bindings:[]} as VerifiedCutMedia;
test('native proposed body requires independent authority even for no Media; producer marker is rejected',async()=>{
  await assert.rejects(()=>prepareApprovedNativeV2Cut(bare,cut,noMedia,noAuthority,now),/CURRENT_MEDIA_AUTHORITY_HOLD/);
  await assert.rejects(()=>prepareApprovedNativeV2Cut({...bare,localAdmissionV1:'current-offers-and-media-v2'},cut,noMedia,noAuthority,now),/UNTRUSTED_NATIVE_ADMISSION_METADATA/);
  await assert.rejects(()=>prepareApprovedNativeV2Cut({...bare,localMediaAuthorityV2:{}},cut,noMedia,noAuthority,now),/UNTRUSTED_NATIVE_ADMISSION_METADATA/);
});

const root=process.env.DAIBILET_SYNTHETIC_MEDIA_TEST_ROOT;
test('verified protected synthetic Media preserves exact public content in proposed v2 body, not an approval',
  {skip:process.platform!=='linux'||process.getuid?.()!==0||!root||process.env.NODE_ENV!=='test'},async t=>{
  const dir=await mkdtemp(join(root!,'case-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const servingRoot=join(dir,'served');await mkdir(servingRoot,{mode:0o700});
  const sharp=createRequire(new URL('../../apps/web/package.json',import.meta.url))('sharp');
  const png=await sharp({create:{width:2,height:2,channels:3,background:'#123456'}}).png().toBuffer();
  const asset={sha256:sha(png),mime:'image/png',bytes:png.length};
  const ref={role:'event-cover',objectId:'E',url:'/images/event.png',assetId:'synthetic-fixture',
    status:'ACCEPTED',rights:'ACTIVE',license:'fixture-only',attribution:'fixture-only',original:asset,delivery:asset};
  const review={cutDigest:cut,bindings:[ref]} as VerifiedCutMedia;
  const dto={...bare,sessions:[{id:'E',imageUrl:ref.url,purchaseUrl:'https://example.invalid/fixture',
    purchaseReady:true,upcomingSlots:[{id:'S',eventId:'E',purchaseUrl:'https://example.invalid/slot'}]}]};
  await writeFile(join(servingRoot,'event.png'),png,{mode:0o600});
  const authority={cutDigest:cut,generation,observedAt:90,validUntil:110,bindings:review.bindings};
  const bytes=Buffer.from(JSON.stringify(authority)),authorityPath=join(dir,'authority.json');
  await writeFile(authorityPath,bytes,{mode:0o400});
  const config={authorityPath,authoritySha256:sha(bytes),generation,servingRoot};
  await verifyCatalogMedia(dto,cut,review,async()=>png);
  const result=await prepareApprovedNativeV2Cut(dto,cut,review,config,now);
  assert.deepEqual(result.sessions,dto.sessions);
  assert.deepEqual(result.commercialOffers,dto.commercialOffers);
  assert.equal(result.localAdmissionV1,'current-offers-and-media-v2');
  assert.deepEqual(result.localMediaAuthorityV2,{generation,authoritySha256:config.authoritySha256});
  await assert.rejects(()=>prepareApprovedNativeV2Cut(dto,cut,review,{...config,generation:'d'.repeat(64)},now),/CURRENT_MEDIA_AUTHORITY_HOLD/);
  await assert.rejects(()=>prepareApprovedNativeV2Cut(dto,cut,review,{...config,authoritySha256:'d'.repeat(64)},now),/CURRENT_MEDIA_FILE_HOLD/);
  await assert.rejects(()=>prepareApprovedNativeV2Cut({...dto,commercialOffers:[]},cut,review,config,now),/COMMERCIAL_IDENTITY_HOLD/);
});
