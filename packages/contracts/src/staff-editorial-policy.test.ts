import { test } from 'node:test';
import assert from 'node:assert/strict';
import { staffEditorialRouteAllowed as allows } from './admin-access.ts';

const base = '/api/admin/rewrite-queue';
test('copywriter reads, generates, edits and rejects, cannot publish', () => {
  assert(allows(['COPYWRITER'],'GET',base));
  for (const path of ['/generate','/fixture-123/approve','/fixture-123/reject']) assert(allows(['COPYWRITER'],'POST',base+path));
  assert.equal(allows(['COPYWRITER'],'POST',base+'/fixture-123/publish'),false);
});
test('catalog editor can publish on exact editorial route', () => {
  assert(allows(['CATALOG_EDITOR'],'POST',base+'/fixture-123/publish'));
});
test('unrecognized, empty and unrelated roles default deny', () => {
  for (const roles of [[],['UNKNOWN'],['FINANCE'],['SUPPORT'],['constructor']]) {
    assert.equal(allows(roles,'GET',base),false);
    assert.equal(allows(roles,'POST',base+'/fixture-123/publish'),false);
  }
});
test('even staff owner does not use editorial-specific policy to enter other admin surfaces', () => {
  for (const role of ['COPYWRITER','CATALOG_EDITOR','SUPERADMIN']) {
    for(const path of ['/api/admin/orders','/api/admin/finance','/api/admin/refunds','/api/admin/staff','/api/admin/suppliers','/api/admin/documents','/api/admin/payouts']) {
      assert.equal(allows([role],'GET',path),false);
      assert.equal(allows([role],'POST',path),false);
    }
  }
});
test('unknown, wrong-method or ambiguous paths deny', () => {
  for(const [method,path] of [['GET',base+'/fixture-123/publish'],['DELETE',base],['POST',base+'/fixture-123/publish/'],['POST',base+'/fixture%2Fother/publish'],['POST',base+'/../publish'],['POST',base+'/fixture-123/unknown']]) {
    assert.equal(allows(['CATALOG_EDITOR'],method!,path!),false);
  }
});

test('general content read/edit is not an editorial queue grant', () => {
  for (const roles of [['SEO'],['PRODUCT'],['AUDITOR'],['COPYWRITER','FINANCE'],['CATALOG_EDITOR','AUDITOR'],['COPYWRITER','UNKNOWN']]) {
    assert.equal(allows(roles,'GET',base),false);
    assert.equal(allows(roles,'POST',base+'/fixture-123/approve'),false);
    assert.equal(allows(roles,'POST',base+'/fixture-123/publish'),false);
  }
});

test('owner and MFA-required roles remain excluded from the narrow personal editorial pilot', () => {
  for (const roles of [['SUPERADMIN'],['FINANCE'],['COPYWRITER','SUPERADMIN'],['CATALOG_EDITOR','FINANCE']]) {
    assert.equal(allows(roles,'GET',base),false);
    assert.equal(allows(roles,'POST',base+'/fixture-123/publish'),false);
  }
});
