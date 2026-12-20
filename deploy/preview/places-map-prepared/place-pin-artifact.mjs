
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { preparePlacesPinProjection } from './place-pin-projection.mjs';
const tag = ({placesRevision,catalogGeneration}={})=>{
  const p=String(placesRevision??''); const c=String(catalogGeneration??'');
  if (!p || !c || p.length>180 || c.length>180) return null;
  return JSON.stringify([p,c]);
};
const PUBLICATION_ID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_JSON=4*1024*1024;
const MAX_LIFE_MS=15*60*1000;
function validate(manifest, now, requireFuture) {
  const key = tag(manifest);
  if (!key || manifest.version!==1 || !PUBLICATION_ID.test(manifest.publicationId) || !Array.isArray(manifest.scopes)) throw new Error('Invalid Places pin manifest');
  const {builtAt,validUntil}=manifest;
  if (!(Number.isSafeInteger(builtAt)&&Number.isSafeInteger(validUntil)&&validUntil>builtAt
        &&validUntil-builtAt<=MAX_LIFE_MS&&builtAt<=now+5000&&(!requireFuture||validUntil>now))) {
    throw new Error('Invalid or stale Places pin manifest');
  }
  return {key,builtAt,validUntil,publicationId:manifest.publicationId,projection:preparePlacesPinProjection(key,manifest.scopes)};
}
export async function publishPlacesPinArtifact(target, manifest) {
  const publication={...manifest,publicationId:randomUUID()};
  validate(publication,Date.now(),true);
  const body=JSON.stringify(publication);
  if (Buffer.byteLength(body)>MAX_JSON) throw new Error('Places pin artifact is too large');
  const tmp=target+'.'+randomUUID()+'.tmp';
  try {
    const fd=await fs.open(tmp,'wx',0o640);
    try { await fd.writeFile(body,'utf8'); await fd.sync(); } finally { await fd.close(); }
    await fs.rename(tmp,target);
    if (process.platform!=='win32') {
      const parent=await fs.open(path.dirname(target),'r');
      try {await parent.sync();} finally {await parent.close();}
    }
  } finally { await fs.rm(tmp,{force:true}); }
}
export function createPlacesPinArtifactReader(clock=Date.now) {
  let current=null;
  return {
    // Lifecycle hook only. HTTP callers use read(), never reload().
    async reload(artifactPath,expected) {
      const expectedKey=tag(expected);
      try {
        const fd=await fs.open(artifactPath,'r');
        let body;
        try {
          const stats=await fd.stat();
          if (!stats.isFile()||stats.size<=0||stats.size>MAX_JSON) return false;
          body=await fd.readFile('utf8');
          if (Buffer.byteLength(body)>MAX_JSON) return false;
        } finally { await fd.close(); }
        const next=validate(JSON.parse(body),clock(),true);
        if (next.key!==expectedKey||next.builtAt<(current?.builtAt??0)) return false;
        current=next;
        return true;
      } catch { return false; }
    },
    read(query,expected) {
      const key=tag(expected);
      if (!current||!key||key!==current.key||clock()>=current.validUntil) return null;
      if (query.snapshot && query.snapshot!==current.publicationId) return null;
      const result=current.projection.read({...query,generation:key});
      return result ? {...result,snapshot:current.publicationId} : null;
    }
  };
}
