import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareStaffEditorialReadModelRequest as prepare} from './staff-editorial-request.ts';

const token='a'.repeat(43);
const base={apiPath:'/api/admin/rewrite-queue',method:'GET',incomingCookie:'buyer_cookie=synthetic; daibilet_admin_session='+token+'; analytics=fixture',incomingOrigin:null,trustedAdminOrigin:'https://admin.example.invalid'};
test('forward one staff cookie only; cache disabled and redirects denied',()=>{
  const result=prepare(base);
  assert.deepEqual(result,{method:'GET',headers:{accept:'application/json',cookie:'daibilet_admin_session='+token},cache:'no-store',redirect:'error'});
});
test('missing, duplicate or malformed session cookie fails closed',()=>{
  for(const cookie of [null,'buyer_cookie=synthetic','daibilet_admin_session=short','daibilet_admin_session='+token+'; daibilet_admin_session='+token,'daibilet_admin_session='+token+'%0D%0A'])assert.equal(prepare({...base,incomingCookie:cookie}),null);
});
test('arbitrary, financial and ambiguous paths never forward credentials',()=>{
  for(const apiPath of ['/api/admin/finance','/api/admin/orders','/api/admin/staff','/events','//other.example.invalid/api/admin/rewrite-queue','/api/admin/rewrite-queue?x=1','/api/admin/rewrite-queue/../orders','/api/admin/rewrite-queue/id%2Fother/publish'])assert.equal(prepare({...base,apiPath}),null);
});
test('mutation requires trusted exact HTTPS admin origin',()=>{
  const post={...base,method:'POST',apiPath:'/api/admin/rewrite-queue/id/approve'};
  for(const incomingOrigin of [null,'null','https://unrelated.example.invalid','https://admin.example.invalid.evil.invalid'])assert.equal(prepare({...post,incomingOrigin}),null);
  const result=prepare({...post,incomingOrigin:base.trustedAdminOrigin});
  assert.equal(result?.headers.origin,base.trustedAdminOrigin);
  assert.equal(result?.headers['content-type'],'application/json');
});
test('missing or malformed origin config and unsupported methods deny',()=>{
  for(const trustedAdminOrigin of ['','http://admin.example.invalid','https://admin.example.invalid/path','https://a:b@admin.example.invalid','https://admin.example.invalid/'])assert.equal(prepare({...base,trustedAdminOrigin}),null);
  assert.equal(prepare({...base,method:'DELETE'}),null);
});
