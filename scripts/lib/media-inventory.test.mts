import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {parseVerifiedMediaInventory,readProtectedCurrentMediaAuthority} from './media-inventory.mts';
const cutDigest='a'.repeat(64);const bindings=Array.from({length:3000},(_,i)=>({objectId:String(i),role:'event-cover',url:'/images/example.png',attribution:'x'.repeat(100)}));
const bytes=Buffer.from(JSON.stringify({cutDigest,bindings}));const digest=(x:Uint8Array)=>createHash('sha256').update(x).digest('hex');const descriptor={version:1 as const,sha256:digest(bytes),bytes:bytes.length,count:bindings.length};
test('separate bounded inventory can exceed 256 KiB while receipt stays small',()=>{assert(bytes.length>256*1024);assert(Buffer.byteLength(JSON.stringify(descriptor))<256);assert.equal(parseVerifiedMediaInventory(bytes,descriptor,cutDigest).bindings.length,3000);});
test('corruption, wrong cut, count or size rejected',()=>{for(const overrides of [{sha256:'c'.repeat(64)},{count:1},{bytes:1},{bytes:65*1024*1024}])assert.throws(()=>parseVerifiedMediaInventory(bytes,{...descriptor,...overrides},cutDigest),/MEDIA_INVENTORY_HOLD/);assert.throws(()=>parseVerifiedMediaInventory(bytes,descriptor,'b'.repeat(64)),/MEDIA_INVENTORY_HOLD/);});
test('protected authority never accepts relative paths or unpinned data',async()=>{await assert.rejects(()=>readProtectedCurrentMediaAuthority('relative.json',digest(bytes)),/CURRENT_MEDIA_FILE_HOLD/);await assert.rejects(()=>readProtectedCurrentMediaAuthority('/unverified','wrong'),/CURRENT_MEDIA_FILE_HOLD/);});
test('inventory counts local and direct references with exact sidecar digest',()=>{
 const data=Buffer.from(JSON.stringify({cutDigest,bindings:[],providerUrls:[{objectId:'direct'}]}));
 const proof={version:1 as const,bytes:data.length,sha256:digest(data),count:1};
 assert.equal(parseVerifiedMediaInventory(data,proof,cutDigest).providerUrls?.length,1);
 assert.throws(()=>parseVerifiedMediaInventory(data,{...proof,count:0},cutDigest),/MEDIA_INVENTORY_HOLD/);
});
