import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hashRendererBytes,verifyRendererRelease} from './prepared-events-renderer-artifact';
const artifact=Buffer.from('export const renderer = true;');
const h=hashRendererBytes(artifact);
const release={schema:'prepared-events-renderer-release-v1',scope:'fixture',releaseId:'test',artifactSha256:h,
 sources:{apiCatalog:h,stockWeb:h,preparedWeb:h,apiFreshness:h},policy:{siteUrl:'https://example.test',hideHpCombo:true,keepLowSignalLegacySeo:true}};
const mb=Buffer.from(JSON.stringify(release));
test('exact independent release + artifact pin verified',()=>assert.deepEqual(verifyRendererRelease(mb,hashRendererBytes(mb),artifact),release));
test('modified manifest or artifact cannot load',()=>{
 assert.throws(()=>verifyRendererRelease(Buffer.concat([mb,Buffer.from(' ')]),hashRendererBytes(mb),artifact));
 assert.throws(()=>verifyRendererRelease(mb,hashRendererBytes(mb),Buffer.from('other')));
});
test('semantic source roles and strict source pin format required',()=>{
 for(const sources of [{apiCatalog:h}, {...release.sources,'../../bad':h},{...release.sources,stockWeb:'invalid'}]){
  const b=Buffer.from(JSON.stringify({...release,sources}));
  assert.throws(()=>verifyRendererRelease(b,hashRendererBytes(b),artifact));
 }
});
