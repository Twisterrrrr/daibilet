import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { preparedLandingsResponse, readPreparedLandings, sha256 } from './prepared-landings-xml.mjs';

const now = 100_000;
const bytes = Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>https://daibilet.ru/novyj-god/kaliningrad</loc></url>\n</urlset>\n');
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'landings-xml-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const authorityPath = join(dir, 'authority.json');
  const scope = 'landings-legacy';
  const receipt = {schema:'prepared-landings-xml-v1',chunk:'landings',scope,sequence:1,validFrom:now-1000,validUntil:now+90500,inputSha256:'a'.repeat(64),xmlSha256:sha256(bytes),xmlBytes:bytes.length,locations:1,lastmods:0};
  const xmlPath = join(dir, receipt.xmlSha256 + '.xml');
  const store = (patch = {}) => writeFile(authorityPath, JSON.stringify({...receipt,...patch}));
  await store();
  await writeFile(xmlPath, bytes);
  return {dir,authorityPath,scope,xmlPath,store,clock:()=>now};
}

test('legacy artifact is returned byte-for-byte; cache cannot outlive receipt', async t => {
  const f=await fixture(t);
  const r=await preparedLandingsResponse(f, {'Cache-Control':'public, s-maxage=900','Content-Type':'application/xml; charset=utf-8'});
  assert.equal(r.status,200);
  assert.equal(r.headers.get('content-type'),'application/xml; charset=utf-8');
  assert.equal(r.headers.get('cache-control'),'public, s-maxage=90, must-revalidate');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()),bytes);
});

test('expired or foreign generation, v2 receipt and lastmod modification fail closed', async t => {
  const f=await fixture(t);
  for (const bad of [{validUntil:now},{inputSha256:'malformed'},{scope:'landings-v2'},{chunk:'landings-v2'},{lastmods:1},{locations:2}]) {
    await f.store(bad);
    const r=await preparedLandingsResponse(f, {'Cache-Control':'public, s-maxage=900'});
    assert.equal(r.status,503);
    assert.equal(r.headers.get('cache-control'),'no-store');
  }
});

test('corruption, partial writes and expiry during read cannot yield 200', async t => {
  const f=await fixture(t);
  let calls=0;
  assert.equal(await readPreparedLandings({...f,clock:()=>++calls===1?now:now+90500}),null);
  await writeFile(f.xmlPath,bytes.subarray(1));
  assert.equal(await readPreparedLandings(f),null);
});

test('v2 serves only its bound receipt even if installed with the same scope label', async t => {
  const f = await fixture(t);
  const requested = {...f, chunk: 'landings-v2'};
  assert.equal(await readPreparedLandings(requested), null);
  await f.store({chunk:'landings-v2'});
  assert.ok(await readPreparedLandings(requested));
  assert.equal(await readPreparedLandings(f), null);
});
