import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {verifyProtectedCurrentCatalogMedia} from './current-media-preflight.mts';
import type {VerifiedCutMedia} from './review-catalog-media.mts';

const sha=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
const now=100,cutDigest='a'.repeat(64),generation='b'.repeat(64);
const dto={sessions:[{id:'E',imageUrl:'/images/event.png'}]};
const body=Buffer.from('synthetic served rendition');
const asset={sha256:sha(body),mime:'image/png',bytes:body.length};
const review={cutDigest,bindings:[{role:'event-cover',objectId:'E',url:'/images/event.png',assetId:'fixture',
  status:'ACCEPTED',rights:'ACTIVE',license:'fixture',attribution:'fixture',original:asset,delivery:asset}]} as VerifiedCutMedia;
const authority={cutDigest,generation,observedAt:90,validUntil:110,bindings:review.bindings};

test('current preflight refuses to infer authority from the received proof',async()=>{
  await assert.rejects(()=>verifyProtectedCurrentCatalogMedia(dto,cutDigest,review,
    {authorityPath:'',authoritySha256:'',generation:'',servingRoot:''},now),/CURRENT_MEDIA_AUTHORITY_HOLD/);
});

// Only an explicitly provided root of a disposable Linux test environment;
// no root path is created or used by the default test run.
const fixtureRoot=process.env.DAIBILET_SYNTHETIC_MEDIA_TEST_ROOT;
test('protected authority + exact serving root passes; wrong bytes or symlink HOLD',
  {skip:process.platform!=='linux'||process.getuid?.()!==0||!fixtureRoot||process.env.NODE_ENV!=='test'},async t=>{
  const dir=await mkdtemp(join(fixtureRoot!,'case-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const servingRoot=join(dir,'images');await mkdir(servingRoot,{mode:0o700});
  const authorityPath=join(dir,'authority.json'),bytes=Buffer.from(JSON.stringify(authority));
  await writeFile(authorityPath,bytes,{mode:0o400});
  const served=join(servingRoot,'event.png');await writeFile(served,body,{mode:0o600});
  const config={authorityPath,authoritySha256:sha(bytes),generation,servingRoot};
  await assert.doesNotReject(()=>verifyProtectedCurrentCatalogMedia(dto,cutDigest,review,config,now));
  await writeFile(served,Buffer.from(body).fill(0));
  await assert.rejects(()=>verifyProtectedCurrentCatalogMedia(dto,cutDigest,review,config,now),/CURRENT_MEDIA_SERVED_ASSET_HOLD/);
  const other=join(dir,'other.png');await writeFile(other,body,{mode:0o600});
  await rm(served);await symlink(other,served);
  await assert.rejects(()=>verifyProtectedCurrentCatalogMedia(dto,cutDigest,review,config,now),/CURRENT_MEDIA_SERVED_ASSET_HOLD/);
});
