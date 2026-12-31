import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat, open} from 'node:fs/promises';
import {dirname, isAbsolute} from 'node:path';
import type {CurrentCatalogMediaAuthority, VerifiedCutMedia} from './review-catalog-media.mts';

const MAX_INVENTORY_BYTES=64*1024*1024;
const SHA=/^[a-f0-9]{64}$/;
const sha=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
const requireThat=(ok:unknown)=>{if(!ok)throw Error('MEDIA_INVENTORY_HOLD');};
export type MediaInventoryDescriptor={version:1;sha256:string;bytes:number;count:number};
/** Receipt holds this bounded descriptor instead of every binding. Bytes must
 * come from the separately delivered inventory, not an arbitrary manifest path. */
export function parseVerifiedMediaInventory(data:Uint8Array, descriptor:MediaInventoryDescriptor, cutDigest:string):VerifiedCutMedia {
  requireThat(descriptor?.version===1 && SHA.test(descriptor.sha256) && SHA.test(cutDigest) &&
    Number.isSafeInteger(descriptor.bytes) && descriptor.bytes>0 && descriptor.bytes<=MAX_INVENTORY_BYTES &&
    data.byteLength===descriptor.bytes && sha(data)===descriptor.sha256 && Number.isSafeInteger(descriptor.count) && descriptor.count>=0);
  const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data));
  requireThat(parsed?.cutDigest===cutDigest && Array.isArray(parsed.bindings) && (parsed.providerUrls===undefined || Array.isArray(parsed.providerUrls)) && parsed.bindings.length+(parsed.providerUrls?.length??0)===descriptor.count);
  return parsed;
}
/** Independent authority generation file: explicit trusted local path, owner
 * and parents root-owned/non-writable, pinned exact bytes, never resolved from
 * producer metadata. This is a reader only; native transaction integration and
 * revocation on rollback require a separate operational contract. */
export async function readProtectedCurrentMediaAuthority(path:string, pinnedSha256:string):Promise<CurrentCatalogMediaAuthority> {
  if(process.platform!=='linux'||!isAbsolute(path)||path.split('/').includes('..')||!SHA.test(pinnedSha256)||constants.O_NOFOLLOW===undefined)
    throw Error('CURRENT_MEDIA_FILE_HOLD');
  let directory=dirname(path);
  for(;;){const s=await lstat(directory);if(!s.isDirectory()||s.uid!==0||(s.mode&0o022)!==0)throw Error('CURRENT_MEDIA_FILE_HOLD');const parent=dirname(directory);if(parent===directory)break;directory=parent;}
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=await file.stat();if(!s.isFile()||s.uid!==0||(s.mode&0o022)!==0||s.size<1||s.size>MAX_INVENTORY_BYTES)throw Error('CURRENT_MEDIA_FILE_HOLD');
    const bytes=Buffer.alloc(s.size+1);let offset=0;while(offset<bytes.length){const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
    if(offset!==s.size||(await file.stat()).ctimeMs!==s.ctimeMs||sha(bytes.subarray(0,offset))!==pinnedSha256)throw Error('CURRENT_MEDIA_FILE_HOLD');
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset)));
  }finally{await file.close();}
}