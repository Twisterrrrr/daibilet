import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {prepareAdmittedPhysicalSidecar} from './lib/prepare-cityfirst-physical-sidecar.mts';
import {projectCityFirstWithoutUnverifiedActions} from './lib/project-cityfirst-admission.mts';
import {PhysicalProjectionReader} from '../apps/backend/src/cityfirst-physical-projection.ts';
import {placeRouteFilters} from '../apps/backend/src/cityfirst-places-physical.ts';
import {matchesCatalogQuery} from '../apps/backend/src/public-catalog.dto.ts';
import {publicVenueRowMatchesCatalogFilter} from '../apps/backend/src/public-venue-read.js';
const [fixture,root,out]=process.argv.slice(2);
assert(fixture&&root&&out&&!fs.existsSync(root));fs.mkdirSync(root);
const read=(name:string)=>JSON.parse(execFileSync('tar',['-xOf',fixture,'A-physical/'+name]).toString('utf8'));
const cut=projectCityFirstWithoutUnverifiedActions({...read('native.json'),placesV1:read('places.json')});
const projected=prepareAdmittedPhysicalSidecar(cut as any,root,true);
const ref=projected.indexes.physicalCityV1;
const dir=path.join(root,ref.manifestSha256);
const reader=new PhysicalProjectionReader(dir,ref.manifestSha256,matchesCatalogQuery);
const results:any[]=[];
for(const [city,raw] of Object.entries(cut.placesV1.cities)){
  const slice=raw as any;
  for(const [type,[typeFilter,subtypeFilter]] of Object.entries(placeRouteFilters)){
    const expected=slice.cards.map((c:any)=>c.row).filter((row:any)=>publicVenueRowMatchesCatalogFilter(row,typeFilter,subtypeFilter));
    const before=reader.bytesRead;
    const shard=reader.places(city,type);
    assert(shard);assert.deepEqual(shard.cards.map(c=>c.row),expected);
    assert.equal(shard.total,expected.length);assert.equal(shard.stats.venues,expected.length);
    assert.deepEqual(shard.stats.types,slice.stats.types);
    assert.deepEqual(shard.stats.cities,slice.stats.cities);
    assert.deepEqual(shard.stats.catalogCategories,slice.stats.catalogCategories);
    results.push({city,type,rows:expected.length,bytesRead:reader.bytesRead-before,citySourceBytes:Buffer.byteLength(JSON.stringify(slice))});
  }
  assert.deepEqual(reader.places(city)?.cards,slice.cards);
}
assert.equal(reader.places('unknown-city','museums'),null);assert.equal(reader.places('moscow','unknown-type'),null);
const file=Object.keys(reader.m.files).find(k=>k.startsWith('places/'))!;
const original=fs.readFileSync(path.join(dir,file));fs.writeFileSync(path.join(dir,file),Buffer.concat([original,Buffer.from(' ')]));
try{assert.throws(()=>reader.read(file))}finally{fs.writeFileSync(path.join(dir,file),original)}
assert.equal(createHash('sha256').update(original).digest('hex'),reader.m.files[file].sha);
fs.writeFileSync(out,JSON.stringify({pass:true,scope:'local immutable sidecar; exact admitted synthetic Places, all route facets; no production or canonical switch',cities:Object.keys(cut.placesV1.cities).length,comparisons:results.length,results,manifestSha256:ref.manifestSha256},null,2));
console.log('PASS',results.length,'city/type comparisons');
