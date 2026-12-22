import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {signTransferAttestation,verifyTransferAttestation} from './prepared-events-transfer-auth';
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const pub=Buffer.from(publicKey.export({format:'pem',type:'spki'})),secret=Buffer.from(privateKey.export({format:'pem',type:'pkcs8'}));
const now=1800000000000,h='a'.repeat(64);
const v={schema:'prepared-events-transfer-v1',scope:'fixture',sequence:now,validUntil:now+3600000,manifestSha256:h,releaseManifestSha256:h};
const raw=Buffer.from(JSON.stringify(v)),sig=signTransferAttestation(raw,secret,'fixture',h,now);
test('valid detached Ed25519 manifest and release attestation',()=>assert.deepEqual(verifyTransferAttestation(raw,sig,pub,'fixture',h,now),v));
test('tampered bytes, forged signature and wrong release or scope rejected',()=>{
 assert.throws(()=>verifyTransferAttestation(Buffer.from(JSON.stringify({...v,manifestSha256:'b'.repeat(64)})),sig,pub,'fixture',h,now));
 assert.throws(()=>verifyTransferAttestation(raw,Buffer.alloc(64),pub,'fixture',h,now));
 assert.throws(()=>verifyTransferAttestation(raw,sig,pub,'other',h,now));
 assert.throws(()=>verifyTransferAttestation(raw,sig,pub,'fixture','b'.repeat(64),now));
});
test('no stale, future or timestamp-only lease extension with valid signing key',()=>{
 assert.throws(()=>verifyTransferAttestation(raw,sig,pub,'fixture',h,now+2700000));
 assert.throws(()=>signTransferAttestation(raw,secret,'fixture',h,now-1));
 assert.throws(()=>signTransferAttestation(Buffer.from(JSON.stringify({...v,validUntil:now+7200000})),secret,'fixture',h,now));
});
