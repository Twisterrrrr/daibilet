import {mkdir,readFile,lstat,writeFile} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import assert from 'node:assert/strict';
import {hashRendererBytes as sha} from '../src/lib/prepared-events-renderer-artifact';
import {readPreparedSitemap,acceptPreparedEventsSitemapBundle} from '../src/lib/prepared-events-sitemap';
import {signTransferAttestation,verifyTransferAttestation} from '../src/lib/prepared-events-transfer-auth';

async function read(p:string,max:number) {
 assert(isAbsolute(p),'absolute protected paths required');
 const s=await lstat(p);assert(s.isFile()&&s.size>0&&s.size<=max);
 const b=await readFile(p);assert(b.length<=max);return b;
}
async function main() {
 const [mode,stage,scope,releasePinFile,keyFile,attestationDir,targetOrIndependentManifestPin]=process.argv.slice(2);
 assert([stage,releasePinFile,keyFile,attestationDir,targetOrIndependentManifestPin].every(p=>p&&isAbsolute(p))&&scope);
 const releasePin=(await read(releasePinFile,1024)).toString('utf8').trim();
 if(mode==='attest') {
  assert(process.env.DAIBILET_SITEMAP_RELEASE_ATTESTOR==='1','separate attestor opt-in required');
  // Independent stage acceptance must provide this protected pin, not the incoming evidence file.
  const manifestPin=(await read(targetOrIndependentManifestPin,1024)).toString('utf8').trim();
  const evidence=JSON.parse((await read(join(stage,'candidate-evidence.json'),100000)).toString('utf8'));
  const ptr=JSON.parse((await read(join(stage,'pointer.json'),100000)).toString('utf8'));
  assert(ptr.current.manifestSha256===manifestPin&&evidence.manifestSha256===manifestPin
   &&ptr.current.sequence===evidence.sequence&&evidence.releaseManifestSha256===releasePin&&evidence.scope===scope);
  const result=await readPreparedSitemap(stage,scope,'events');
  assert(result&&sha(result.xml)===evidence.xmlSha256);
  const raw=Buffer.from(JSON.stringify({schema:'prepared-events-transfer-v1',scope,sequence:evidence.sequence,validUntil:evidence.validUntil,
   manifestSha256:manifestPin,releaseManifestSha256:releasePin}));
  const sig=signTransferAttestation(raw,await read(keyFile,8192),scope,releasePin,Date.now());
  await mkdir(attestationDir,{mode:0o700});
  await writeFile(join(attestationDir,'attestation.json'),raw,{flag:'wx',mode:0o640});
  await writeFile(join(attestationDir,'attestation.sig'),sig,{flag:'wx',mode:0o640});
  console.info(JSON.stringify({event:'prepared_events_sitemap_transfer_attested',scope,sequence:evidence.sequence}));
 }else if(mode==='receive') {
  assert(process.env.DAIBILET_SITEMAP_TRANSFER_RECEIVER==='1','explicit serving receiver opt-in required');
  const a=verifyTransferAttestation(await read(join(attestationDir,'attestation.json'),4096),await read(join(attestationDir,'attestation.sig'),64),
   await read(keyFile,8192),scope,releasePin,Date.now());
  // Ensure signed sequence, lease and manifest bytes agree before any pointer write.
  const incoming=JSON.parse((await read(join(stage,'pointer.json'),100000)).toString('utf8'));
  assert(incoming.current.sequence===a.sequence&&incoming.current.manifestSha256===a.manifestSha256&&
   /^events-[a-z0-9-]{1,80}$/.test(incoming.current.directory),'signed/current mismatch');
  assert((await lstat(join(stage,incoming.current.directory))).isDirectory(),'incoming generation directory must not be a symlink');
  const mb=await read(join(stage,incoming.current.directory,'manifest.json'),8192);
  const m=JSON.parse(mb.toString('utf8'));
  assert(sha(mb)===a.manifestSha256&&m.sequence===a.sequence&&m.scope===a.scope&&m.validFrom===a.sequence&&m.validUntil===a.validUntil);
  const sequence=await acceptPreparedEventsSitemapBundle({dir:targetOrIndependentManifestPin,sourceDir:stage,scope,manifestSha256:a.manifestSha256});
  assert.equal(sequence,a.sequence);
  console.info(JSON.stringify({event:'prepared_events_sitemap_authenticated_receive',scope,sequence}));
 }else throw Error('attest/receive mode required');
}
main().catch(e=>{console.error(e instanceof Error?e.message:'authenticated transfer failed');process.exitCode=1;});
