import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activateEventSeoBaseline, applyRetainedEventSitemap, buildRetainedEventSeoIndex, findRetainedEventSeo, type RetainedEventSeoRecord } from './event-slot-reviewed-registry';

const saved = (slug: string, member: boolean): RetainedEventSeoRecord => ({
  sourcePath: '/events/' + slug,
  review:{reviewId:'audit-1', previous:{slug,canonicalPath:'/events/'+slug,noindex:!member,lifecycle:'evergreen'},
    decision:{kind:'retain'}},
  sitemap:{member,lastmod:member?'2026-12-20T00:00:00Z':null},
});
test('unconfigured safety mode leaves every route and sitemap entry unchanged', () => {
  const entries = [{url:'/events/x', lastmod:'existing'}];
  assert.equal(findRetainedEventSeo('x'), undefined);
  assert.equal(applyRetainedEventSitemap(entries,x=>x.url,()=>assert.fail('no new output')),entries);
});
test('durable sitemap decision alters only the explicitly reviewed paths, with stable lastmod', () => {
  const existing = {url:'/events/unrelated',lastmod:'unchanged'};
  const input = [existing,{url:'/events/old-closed',lastmod:'unexpected'}];
  const index = buildRetainedEventSeoIndex([saved('old-closed',false),saved('old-keep',true)]);
  const output = applyRetainedEventSitemap(input, x=>x.url, r=>({url:r.sourcePath,lastmod:r.sitemap.lastmod!}),index);
  assert.deepEqual(output,[existing,{url:'/events/old-keep',lastmod:'2026-12-20T00:00:00Z'}]);
  assert.equal(output[0],existing);
});
test('duplicate paths and adding noindex to sitemap require fail-closed review', () => {
  const r=saved('old-closed',false);
  assert.throws(()=>buildRetainedEventSeoIndex([r,r]));
  assert.throws(()=>buildRetainedEventSeoIndex([{...r,sitemap:{member:true,lastmod:null}}]));
  assert.throws(()=>buildRetainedEventSeoIndex([{...r,sourcePath:'/events/another'}]));
});

test('frozen mode accepts independent exact coverage only and survives repeated startup', () => {
  const one = saved('one',true);
  const config: Parameters<typeof activateEventSeoBaseline>[0] = {mode:'frozen',manifestId:'review-1',
    inventorySha256:'a'.repeat(64),expectedSourcePaths:['/events/one'],records:[one]};
  for (const wrong of [[],['/events/one','/events/two'],['/events/one','/events/one'],['/events/two']]) {
    assert.throws(()=>activateEventSeoBaseline({...config,expectedSourcePaths:wrong}));
  }
  assert.deepEqual([...activateEventSeoBaseline(config).retained], [...activateEventSeoBaseline(config).retained]);
  assert.equal(activateEventSeoBaseline(config).frozen,true);
});
