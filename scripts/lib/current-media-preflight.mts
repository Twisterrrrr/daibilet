import {constants} from 'node:fs';
import {lstat, open} from 'node:fs/promises';
import {isAbsolute, dirname, join, relative} from 'node:path';
import {readProtectedCurrentMediaAuthority} from './media-inventory.mts';
import {hasCutMedia, verifyCurrentCatalogMedia, type VerifiedCutMedia} from './review-catalog-media.mts';

type CurrentMediaConfig = {authorityPath:string, authoritySha256:string, generation:string, servingRoot:string};

/** The serving root is a separate operator-supplied deployment path. Every
 * directory/file is checked before reading; a producer-supplied URL cannot
 * select a different root, introduce path segments or follow a symlink. */
export async function readExactServedMedia(root:string, url:string, max:number):Promise<Uint8Array>{
  const hold=()=>Error('CURRENT_MEDIA_SERVED_ASSET_HOLD');
  if(process.platform!=='linux'||!isAbsolute(root)||root.split('/').includes('..')||
     typeof url!=='string'||!/^\/images\/[A-Za-z0-9][A-Za-z0-9_./-]+\.(?:jpg|jpeg|png|webp)$/.test(url)||
     url.split('/').some(p=>p==='..'||p==='.')||!Number.isSafeInteger(max)||max<1||max>12*1024*1024)throw hold();
  const filename=join(root,url.slice('/images/'.length));
  const rel=relative(root,filename);
  if(!rel||rel==='..'||rel.startsWith('../')||isAbsolute(rel))throw hold();
  for(let dir=dirname(filename);;dir=dirname(dir)){
    const info=await lstat(dir);
    if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==0||(info.mode&0o022)!==0)throw hold();
    if(dirname(dir)===dir)break;
  }
  const file=await open(filename,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const info=await file.stat();
    if(!info.isFile()||info.size!==max||info.uid!==0||(info.mode&0o022)!==0)throw hold();
    const bytes=Buffer.alloc(max);let at=0;
    while(at<max){const {bytesRead}=await file.read(bytes,at,max-at,at);if(!bytesRead)throw hold();at+=bytesRead;}
    const after=await file.stat();
    if(after.size!==info.size||after.ctimeMs!==info.ctimeMs)throw hold();
    return bytes;
  }finally{await file.close();}
}

/** Read-only preflight; not an authority issuer, publication authorization or
 * replacement for the transactional native assertion/rollback contract. */
export async function verifyProtectedCurrentCatalogMedia(dto:Record<string,unknown>,cutDigest:string,
 review:VerifiedCutMedia,config:CurrentMediaConfig,now=Date.now()):Promise<void>{
  if(!hasCutMedia(review))return;
  if(!config.authorityPath||!config.authoritySha256||!config.generation||!config.servingRoot)
    throw Error('CURRENT_MEDIA_AUTHORITY_HOLD');
  const authority=await readProtectedCurrentMediaAuthority(config.authorityPath,config.authoritySha256);
  await verifyCurrentCatalogMedia(dto,cutDigest,review,authority,config.generation,now,
    (url,max)=>readExactServedMedia(config.servingRoot,url,max));
}
