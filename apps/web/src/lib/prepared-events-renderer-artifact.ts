import { createHash } from 'node:crypto';
export const hashRendererBytes=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const digest=/^[a-f0-9]{64}$/;
export type RendererRelease={
  schema:'prepared-events-renderer-release-v1';
  scope:string;
  releaseId:string;
  artifactSha256:string;
  sources:Record<string,string>;
  policy:{siteUrl:string;hideHpCombo:boolean;keepLowSignalLegacySeo:boolean};
};
export function verifyRendererRelease(manifest:Buffer,independentPin:string,artifact:Buffer):RendererRelease {
  if(manifest.length>1024*1024||!digest.test(independentPin)||hashRendererBytes(manifest)!==independentPin)
    throw new Error('Release authority manifest pin mismatch');
  const m=JSON.parse(manifest.toString('utf8')) as RendererRelease;
  if(m.schema!=='prepared-events-renderer-release-v1'||!m.scope||!m.releaseId||
    artifact.length===0||artifact.length>16*1024*1024||hashRendererBytes(artifact)!==m.artifactSha256||
    !m.sources||Object.keys(m.sources).length<4||Object.keys(m.sources).length>4096||
    !['apiCatalog','stockWeb','preparedWeb','apiFreshness'].every(k=>Object.hasOwn(m.sources,k))||
    !Object.entries(m.sources).every(([k,v])=>/^[a-zA-Z0-9._/-]{1,250}$/.test(k)&&!k.startsWith('/')&&!k.includes('..')&&digest.test(v))||
    !m.policy||!/^https:\/\/[a-z0-9.-]+$/.test(m.policy.siteUrl)||
    typeof m.policy.hideHpCombo!=='boolean'||typeof m.policy.keepLowSignalLegacySeo!=='boolean')
    throw new Error('Release artifact or source manifest invalid');
  return m;
}
