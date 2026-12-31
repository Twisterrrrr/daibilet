import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const source=readFileSync(new URL('../publish-local-catalog-pointer.mjs',import.meta.url),'utf8');
const binding='if (!previewOnly) process.env.DATABASE_URL = publisherUrl;';
const backend=createRequire(new URL('../../apps/backend/package.json',import.meta.url));
const sidecar=new URL('./prepare-cityfirst-physical-sidecar.mts',import.meta.url).href;
const client=pathToFileURL(backend.resolve('@daibilet/db')).href;
const loader=pathToFileURL(backend.resolve('tsx')).href;
const reader='postgresql://reader:dummy@127.0.0.1:1/catalog_test';
const publisher='postgresql://publisher:dummy@127.0.0.1:1/catalog_test';
function probe(previewOnly:boolean,oldOrder=false) {
  const env={...process.env,NODE_ENV:'test',DATABASE_URL:reader,DAIBILET_PG_CATALOG_PUBLISHER_URL:publisher};
  // Fresh ESM process; no actual DB I/O (port 1, no query). Use the exact
  // publisher's guarded assignment and the real sidecar/DB import graph.
  const code=`const previewOnly=${previewOnly}; const publisherUrl=process.env.DAIBILET_PG_CATALOG_PUBLISHER_URL; ${oldOrder?'':binding}
  await import(${JSON.stringify(sidecar)}); ${oldOrder?'process.env.DATABASE_URL=publisherUrl;':''}
  const db=await import(${JSON.stringify(client)}); const pool=globalThis.__daibiletPgPool;
  console.log(JSON.stringify({publisher:db.databaseUrl===publisherUrl,poolPublisher:pool.options.connectionString===publisherUrl,connections:pool.totalCount})); await db.disconnectPrisma();`;
  const result=spawnSync(process.execPath,['--import',loader,'--input-type=module','-e',code],{env,encoding:'utf8',timeout:30000});
  assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout.trim());
}
test('publisher datasource is fixed after role guards and before the first dynamic module import',()=>{
  const guard=source.indexOf('approvedDatabase = { db:'); const bind=source.indexOf(binding),firstImport=source.indexOf('await import('),preview=source.indexOf('if (previewOnly) {'),db=source.indexOf('const { prisma, disconnectPrisma, databaseUrl }');
  assert(guard>=0&&guard<bind&&bind<firstImport&&firstImport<preview&&preview<db);
  assert.equal(source.match(/process\.env\.DATABASE_URL = publisherUrl/g)?.length,1);
  assert(source.includes("throw new Error('CATALOG_PUBLISHER_DATASOURCE_PREINITIALIZED')"));
});
test('real imported sidecar graph pins restricted publisher, old order demonstrably pins reader, preview stays unprivileged',()=>{
  assert.deepEqual(probe(false),{publisher:true,poolPublisher:true,connections:0});
  assert.deepEqual(probe(false,true),{publisher:false,poolPublisher:false,connections:0});
  assert.deepEqual(probe(true),{publisher:false,poolPublisher:false,connections:0});
});