import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
import { createPlacesPinLifecycle } from './place-pin-lifecycle.mjs';
import { createPublicVenueRouteHandler } from '../../../apps/backend/src/public-venue-handler.ts';

const dir = await mkdtemp(path.join(os.tmpdir(), 'daibilet-pins-http-'));
let generation = '496';
let broad = 0;
const lifecycle = createPlacesPinLifecycle({
  path: path.join(dir, 'pins.json'),
  readRevision: async () => ({placesRevision:'stage', catalogGeneration:generation}),
  buildScopes: async () => [{
    city:'moskva', type:'', pins:Array.from({length:251}, (_, i) => ({
      id:generation+'-'+i, latitude:55.7, longitude:37.6,
    })),
  }],
});
const handler = createPublicVenueRouteHandler({
  buildVenues: async () => { broad++; throw new Error('legacy catalog called'); },
  buildVenue: async () => null,
  buildVenueMapTip: async () => null,
  readPreparedPins: q => lifecycle.read(Object.fromEntries(q)),
});
const server = createServer((req,res) => {
  const url = new URL(req.url,'http://localhost');
  void handler({request:req,response:res,method:req.method,pathname:url.pathname,searchParams:url.searchParams})
    .catch(() => {res.statusCode=500; res.end();});
});
server.listen(0,'127.0.0.1');
try {
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const endpoint=origin+'/api/public/venues?mode=pins&pinSource=prepared&geoScope=city&city=moskva';
  const cold=await fetch(endpoint);
  assert.equal(cold.status,503);
  assert.equal(cold.headers.get('cache-control'),'no-store');
  assert.equal((await fetch(endpoint+'&page=2')).status,400);
  await lifecycle.refresh();
  assert.equal(await lifecycle.poll(),true);

  const src=readFileSync(new URL('../../../apps/web/src/lib/venue-catalog-feed.ts',import.meta.url),'utf8');
  const start=src.indexOf('export async function fetchVenueCatalogPins(');
  assert.ok(start>=0);
  const body=stripTypeScriptTypes(src.slice(start).trim().replace(/^export /,''));
  const buildParams=query=>new URLSearchParams(query);
  const normal=new Function('fetch','buildVenueCatalogSearchParams',body+'\nreturn fetchVenueCatalogPins;')(
    (request,init)=>fetch(origin+request,init), buildParams);
  const same=await normal({city:'moskva'},undefined,'prepared');
  assert.equal(same.length,251);
  assert.equal(same.at(-1).id,'496-250');

  let page=0;
  const changing=new Function('fetch','buildVenueCatalogSearchParams',body+'\nreturn fetchVenueCatalogPins;')(
    async (request,init)=>{
      if (++page===2) {
        generation='497';
        await lifecycle.refresh();
        assert.equal(await lifecycle.poll(),true);
      }
      return fetch(origin+request,init);
    }, buildParams);
  await assert.rejects(changing({city:'moskva'},undefined,'prepared'),/map_snapshot_unavailable/);
  const after=await normal({city:'moskva'},undefined,'prepared');
  assert.equal(after.length,251);
  assert.ok(after.every(pin=>pin.id.startsWith('497-')));
  assert.equal(broad,0);
  console.log('PASS: real HTTP handler and web paginator, cold 503, generation rollover rejects mixed pages, retry returns 251 fresh pins, zero legacy calls');
} finally {
  await new Promise(resolve=>server.close(resolve));
  await unlink(path.join(dir, 'pins.json')).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await rmdir(dir);
}
