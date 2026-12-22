import {createPublicKey,sign,verify,createPrivateKey} from 'node:crypto';
const digest=/^[a-f0-9]{64}$/;
export type TransferAttestation={schema:'prepared-events-transfer-v1';scope:string;sequence:number;validUntil:number;manifestSha256:string;releaseManifestSha256:string};
export function validateTransferAttestation(raw:Buffer,scope:string,releasePin:string,now:number):TransferAttestation {
 if(raw.length===0||raw.length>4096)throw new Error('Transfer attestation size');
 const m=JSON.parse(raw.toString('utf8')) as TransferAttestation;
 if(m.schema!=='prepared-events-transfer-v1'||m.scope!==scope||!digest.test(releasePin)||
  m.releaseManifestSha256!==releasePin||!digest.test(m.manifestSha256)||
  !Number.isSafeInteger(m.sequence)||!Number.isSafeInteger(m.validUntil)||
  m.sequence>now||m.validUntil!==m.sequence+3600000||m.validUntil-now<=900000)
   throw new Error('Transfer scope/release/lease invalid');
 return m;
}
export function signTransferAttestation(raw:Buffer,secret:Buffer,scope:string,releasePin:string,now:number) {
 validateTransferAttestation(raw,scope,releasePin,now);
 const key=createPrivateKey(secret);if(key.asymmetricKeyType!=='ed25519')throw new Error('Ed25519 attestor required');
 return sign(null,raw,key);
}
export function verifyTransferAttestation(raw:Buffer,signature:Buffer,publicKey:Buffer,scope:string,releasePin:string,now:number) {
 const m=validateTransferAttestation(raw,scope,releasePin,now);
 const key=createPublicKey(publicKey);
 if(key.asymmetricKeyType!=='ed25519'||signature.length!==64||!verify(null,raw,key,signature))
  throw new Error('Transfer attestation signature invalid');
 return m;
}
