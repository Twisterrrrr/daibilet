import assert from 'node:assert/strict';
import test from 'node:test';
import QRCode from 'qrcode';
import { ownerAuthenticatorUri } from './admin-mfa-qr';

test('local TOTP QR has correct issuer, algorithm, six digits and 30 second period',async()=>{
  const fixture='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const uri=ownerAuthenticatorUri(fixture);
  const url=new URL(uri);assert.equal(url.protocol,'otpauth:');assert.equal(url.hostname,'totp');
  assert.equal(url.searchParams.get('secret'),fixture);assert.equal(url.searchParams.get('issuer'),'DAIBILET');
  assert.equal(url.searchParams.get('algorithm'),'SHA1');assert.equal(url.searchParams.get('digits'),'6');assert.equal(url.searchParams.get('period'),'30');
  assert.throws(()=>ownerAuthenticatorUri('invalid'));
  const png=await QRCode.toDataURL(uri,{width:240,margin:4,errorCorrectionLevel:'M'});
  assert(png.startsWith('data:image/png;base64,'));
});
