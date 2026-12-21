import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { canonicalPlacesMapResponse, readVerifiedPlacesXml, renderVerifiedPlacesXml, selectPlacesSitemapIndex } from './canonical-places-sitemap';

const origin='https://daibilet.ru';
const place={requestedPath:'/places/museums/real-museum',canonicalPath:'/places/museums/real-museum',status:200,
  redirected:false,publishedEditorial:true,indexable:true,lastmod:'2026-12-20T12:00:00.000Z'};
const other={...place,requestedPath:'/places/museums/second',canonicalPath:'/places/museums/second',lastmod:undefined};
const legacyIndex=['static','events','cities','venues','landings','landings-v2','blog']
  .map(key=>`<loc>${origin}/sitemaps/${key}.xml</loc>`).join('\n');
const hash=(s: string)=>createHash('sha256').update(s).digest('hex');

test('emits only verified editorial URLs, preserving exact canonical paths, order and real lastmod',()=>{
  const xml=renderVerifiedPlacesXml(origin,[place,{...place,indexable:false},{...place,publishedEditorial:false},other]);
  assert.equal((xml.match(/<loc>/g)||[]).length,2);
  assert(xml.indexOf(place.requestedPath)<xml.indexOf(other.requestedPath));
  assert.equal((xml.match(/<lastmod>/g)||[]).length,1);
  for(const candidate of [
    {...place,redirected:true}, {...place,status:404}, {...place,canonicalPath:'/venues/legacy'},
    {...place,requestedPath:'/locations/legacy',canonicalPath:'/locations/legacy'},
  ]) assert.throws(()=>renderVerifiedPlacesXml(origin,[candidate]));
  assert.throws(()=>renderVerifiedPlacesXml(origin,[place,place]));
  assert.throws(()=>renderVerifiedPlacesXml(origin,[{...place,indexable:false}]));
});
test('exact root link set changes one child only after verified readiness',()=>{
  assert.equal(selectPlacesSitemapIndex(legacyIndex,origin,false),legacyIndex);
  const ready=selectPlacesSitemapIndex(legacyIndex,origin,true);
  assert.equal(ready,legacyIndex.replace('/sitemaps/venues.xml','/sitemaps/places.xml'));
  assert.equal((ready.match(/<loc>/g)||[]).length,7);
});
test('same verified snapshot is byte exact; missing, expired and even signed legacy body are rejected',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'canonical-places-')); const authority=join(dir,'receipt.json');
  const input={dir,authority,scope:'fixture',origin,clock:()=>2000};
  assert.equal(await readVerifiedPlacesXml(input),null);
  const xml=renderVerifiedPlacesXml(origin,[place]);
  async function publish(content:string, validUntil=5000){
    const xmlSha256=hash(content);
    await writeFile(join(dir,xmlSha256+'.xml'),content);
    await writeFile(authority,JSON.stringify({schema:'canonical-places-sitemap-v1',scope:'fixture',origin,inputsSha256:hash('approved-fixture'),
      xmlSha256,bytes:Buffer.byteLength(content),count:1,validFrom:1000,validUntil}));
  }
  await publish(xml);
  assert.equal((await readVerifiedPlacesXml(input))?.xml.toString(),xml);
  assert.equal(await readVerifiedPlacesXml({...input,clock:()=>5000}),null);
  assert.equal(await readVerifiedPlacesXml({...input,scope:'foreign'}),null);
  await publish(xml.replace(place.requestedPath,'/venues/legacy'));
  assert.equal(await readVerifiedPlacesXml(input),null);
});
test('default-off child is 503/no-store and verified child returns unchanged XML', async()=>{
  const envKeys=['DAIBILET_CANONICAL_PLACES_SITEMAP','DAIBILET_CANONICAL_PLACES_SITEMAP_DIR','DAIBILET_CANONICAL_PLACES_SITEMAP_AUTHORITY','DAIBILET_CANONICAL_PLACES_SITEMAP_SCOPE'] as const;
  const old=envKeys.map(k=>process.env[k]);
  try {
    process.env[envKeys[0]]='0';
    const off=await canonicalPlacesMapResponse(origin);
    assert.equal(off.status,503);assert.equal(off.headers.get('cache-control'),'no-store');
    const dir=await mkdtemp(join(tmpdir(),'places-response-')),authority=join(dir,'receipt.json');
    process.env[envKeys[0]]='1';process.env[envKeys[1]]=dir;process.env[envKeys[2]]=authority;process.env[envKeys[3]]='sample';
    const missing=await canonicalPlacesMapResponse(origin);
    assert.equal(missing.status,503);assert.equal(missing.headers.get('cache-control'),'no-store');
    const xml=renderVerifiedPlacesXml(origin,[place]),xmlSha256=hash(xml),now=Date.now();
    await writeFile(join(dir,xmlSha256+'.xml'),xml);
    await writeFile(authority,JSON.stringify({schema:'canonical-places-sitemap-v1',scope:'sample',origin,inputsSha256:hash('sample'),
      xmlSha256,bytes:Buffer.byteLength(xml),count:1,validFrom:now-100,validUntil:now+12000}));
    const response=await canonicalPlacesMapResponse(origin);
    assert.equal(response.status,200);assert.equal(await response.text(),xml);
    const remaining=Number(/^public, s-maxage=(\d+), must-revalidate$/.exec(response.headers.get('cache-control')??'')?.[1]);
    assert(remaining>0 && remaining<=12);
  } finally {
    envKeys.forEach((key,i)=>{if(old[i]===undefined) delete process.env[key]; else process.env[key]=old[i];});
  }
});
