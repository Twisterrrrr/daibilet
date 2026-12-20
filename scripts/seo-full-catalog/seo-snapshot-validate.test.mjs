import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateSeo } from './seo-snapshot-validate.mjs';

const origin='https://example.test', U=origin+'/events/first', V=origin+'/places/museum';
const sha='a'.repeat(64), fixtureId='fixed-archive';
function row(url){
  return {url,entityId:'id:'+url,http:[{url,status:200,location:null}],canonical:url,target:null,
    robots:{meta:['index, follow'],xRobotsTag:[],effective:Object.fromEntries(['default','googlebot','yandex'].map(x=>[x,{crawl:true,index:true,follow:true}]))},
    sitemaps:[origin+'/sitemaps/catalog.xml'],internalLinks:[V,U],migrationDecision:'keep',purchase:[]};
}
const offer={provider:'Tickets',eventId:'E-1',physicalSessionId:'S-2',tariffId:'T-3',widgetId:'W-4',
  endpoint:'https://widget.example.test/open',params:[['date','2027-01-05'],['quantity','1']]};
function fixture(synthetic=false){
  const universe={schema:'daibilet-seo-universe/v1',fixtureId,inputSha256:sha,origin,kind:synthetic?'synthetic':'full-catalog',
    enumeration:{method:'authoritative-public-registry',independentOfCaptures:true,complete:true,scope:'full-public-catalog'},before:[U,V],after:[V,U]};
  const before={schema:'daibilet-seo-snapshot/v1',fixtureId,inputSha256:sha,captureId:'before',rows:[row(U),row(V)]};
  before.rows[0].purchase=[structuredClone(offer)];
  const after=structuredClone(before);
  after.captureId='after';
  return {mode:'publication',universe,before,after,synthetic};
}
function fields(r){ const {url,...value}=structuredClone(r);return value; }
function migration(f, names){
  f.mode='migration';
  f.rollback={...structuredClone(f.before),captureId:'rollback'};
  f.allowlist={schema:'daibilet-seo-migration/v1',fixtureId,
    changes:[{url:U,fields:names,reason:'isolated exact test migration',before:fields(f.before.rows[0]),after:fields(f.after.rows[0])}]};
  return f;
}
test('four zero-drift gates accept order-only changes, preserve duplicates in purchase parameters',()=>{
  for(const mode of ['publication','text','dto-epoch','web-restart']){
    const f=fixture();f.mode=mode;
    f.after.rows[0].internalLinks.reverse();
    f.after.rows[0].purchase[0].params.reverse();
    f.after.rows[0].purchase[0].provider='tickets';
    f.after.rows.reverse();
    assert.equal(validateSeo(f).changed,0);
  }
  const f=fixture();f.after.rows[0].purchase[0].params.push(['quantity','1']);
  assert.throws(()=>validateSeo(f),/unapproved change \(purchase\)/);
});
test('missing, duplicate, extra or parameter-mutated URLs and false universe coverage are blocked',()=>{
  for(const mutation of [
    f=>f.after.rows.pop(),
    f=>f.after.rows.push(row(V)),
    f=>f.after.rows.push(row(V+'?city=z')),
    f=>{f.after.rows[1]=row(V+'?city=z');},
    f=>{f.universe.enumeration.independentOfCaptures=false;},
    f=>{f.universe.enumeration.scope='selected-pages';},
    f=>{f.universe.enumeration.complete=false;},
    f=>{f.before.rows=[];},
    f=>{f.after.captureId=f.before.captureId;},
    f=>{f.after.inputSha256='b'.repeat(64);},
    f=>{f.after.rows[0].unexpected='rogue field';},
  ]) {const f=fixture();mutation(f);assert.throws(()=>validateSeo(f));}
});
test('each SEO-critical field drift is a hard failure',()=>{
  const muts=[
    [r=>{r.entityId='different';},/entityId/],
    [r=>{r.canonical=V;},/canonical/],
    [r=>{r.sitemaps=[];},/sitemaps/],
    [r=>{r.internalLinks.push(V+'?region=west');},/internalLinks/],
    [r=>{r.robots.effective.yandex.crawl=false;},/robots/],
    [r=>{r.robots.xRobotsTag=['yandex: noindex'];r.robots.effective.yandex.index=false;},/robots/],
    [r=>{r.robots.meta=['noindex'];},/ignores noindex/],
    [r=>{r.migrationDecision='hold';},/migrationDecision/],
    [r=>{r.purchase[0].physicalSessionId='wrong-slot';},/purchase/],
    [r=>{r.purchase[0].tariffId='different';},/purchase/],
    [r=>{r.purchase[0].params.push(['operator','wrong']);},/purchase/],
    [r=>{r.http[0].status=503;},/unexpected status/],
  ];
  for(const [change,want] of muts){const f=fixture();change(f.after.rows[0]);assert.throws(()=>validateSeo(f),want);}
});
test('exact migration can preserve request URL and uses actual connected chain + rollback',()=>{
  const f=fixture();const r=f.after.rows[0];
  r.canonical=V;r.target=V;r.http=[{url:U,status:301,location:V},{url:V,status:200,location:null}];r.migrationDecision='redirect';
  migration(f,['migrationDecision','target','canonical','http']);
  assert.equal(validateSeo(f).changed,1);
  assert.throws(()=>validateSeo({...f,rollback:undefined}));
  const mismatch=structuredClone(f);mismatch.rollback.rows[0].entityId='other';
  assert.throws(()=>validateSeo(mismatch),/rollback.*baseline mismatch/);
  const wrongField=structuredClone(f);wrongField.allowlist.changes[0].fields.pop();
  assert.throws(()=>validateSeo(wrongField),/must name exactly the changed fields/);
  f.after.rows[0].http[0].location=U;
  assert.throws(()=>validateSeo(f),/chain not connected/);
});
test('both-noindex is diagnostic for approved migration, not a bypass',()=>{
  const f=fixture();
  for(const capture of [f.before,f.after]){
    const r=capture.rows[0];r.robots.meta=['none'];
    for(const b of Object.values(r.robots.effective)){b.index=false;b.follow=false;}
  }
  f.after.rows[0].migrationDecision='hold';
  migration(f,['migrationDecision']);
  assert.equal(validateSeo(f).warnings.length,2);
  f.after.rows[0].purchase[0].widgetId='unapproved';
  assert.throws(()=>validateSeo(f),/candidate differs/);
});
test('adding an inventoried URL requires exact presence permission and exact rollback universe',()=>{
  const f=fixture();const W=origin+'/events/new?city=spb';
  f.after.rows.push(row(W)); f.universe.after.push(W);
  f.mode='migration';f.rollback={...structuredClone(f.before),captureId:'rollback'};
  f.allowlist={schema:'daibilet-seo-migration/v1',fixtureId,
    changes:[{url:W,fields:['presence'],reason:'new city read-model membership',before:null,after:fields(f.after.rows.at(-1))}]};
  assert.equal(validateSeo(f).changed,1);
  f.rollback.rows.push(row(W));
  assert.throws(()=>validateSeo(f),/rollback.*coverage mismatch/);
});
test('CLI returns TEST_ONLY for synthetic, nonzero without explicit mode or on malformed input',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'seo-snapshot-validator-'));
  const f=fixture(true);const files=['universe','before','after'].map(x=>path.join(tmp,x+'.json'));
  try{
    for(const [i,x] of ['universe','before','after'].entries()) fs.writeFileSync(files[i],JSON.stringify(f[x]));
    const cli=fileURLToPath(new URL('./seo-snapshot-validate.mjs',import.meta.url));
    const run=(...extra)=>spawnSync(process.execPath,[cli,...extra,'text',...files],{encoding:'utf8'});
    assert.equal(run().status,1);
    const ok=run('--synthetic');
    assert.equal(ok.status,0,ok.stderr);
    assert.equal(JSON.parse(ok.stdout).status,'TEST_ONLY');
    fs.writeFileSync(files[2],'{corrupt');
    assert.equal(run('--synthetic').status,1);
  }finally{
    for(const file of files) if(fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(tmp);
  }
});
