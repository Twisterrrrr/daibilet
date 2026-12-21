import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const root = new URL('../',import.meta.url);
const read=p=>fs.readFileSync(new URL(p,root),'utf8');
const migration=read('packages/db/prisma/migrations/20261221143600_physical_event_seo_admission/migration.sql');
const guard=read('scripts/lib/event-import-guard.js');
const macro=name=>{const value=guard.match(new RegExp(name+'\\s*=\\s*\x60([\\s\\S]+?)\x60')); assert.ok(value,name); return value[1];};
const args=(id,title)=>[id,title,id,'desc','DATED','READY','PUBLIC','img',1000,2,'city','venue','category','sub'];
function sqlFor(path,id,title){
 const values=args(id,title);
 if(path.includes('tc-')) values.splice(7,0,'12+');
 const begin=read(path).indexOf('insert into "Event" (');
 const sql=read(path).slice(begin).split('\x60',1)[0].trim().replace(/\s+returning id$/, '');
 assert.match(sql,/updatedAt" = now\(\)(?:\s+returning id)?$/);
 return sql.replace(/\$\{(EVENT_UPSERT_SLUG|EVENT_UPSERT_STATUS)\}/g,(_,key)=>macro(key)).replace(/\$(\d+)/g,(_,i)=>typeof values[i-1]==='number' ? values[i-1] : "'"+values[i-1]+"'")+";";
}
const tc='scripts/tc-import-catalog.js', tep='scripts/tep-import-fixtures.js';
const sql=[
 'CREATE TABLE "Event" (id text PRIMARY KEY, title text, slug text, description text, kind text, status text,"sourceStatus" text,"ageLimit" text,"imageUrl" text,"priceFromRub" int,"ticketsVacant" int,"primaryCityId" text,"venueId" text,"categoryId" text,"primarySubcategoryId" text,"isIndexable" boolean NOT NULL DEFAULT true,"createdAt" timestamptz,"updatedAt" timestamptz);',
 'CREATE TABLE "EventOverride" ("eventId" text,"editorStatus" text,title text,description text,"imageUrl" text);',
 "INSERT INTO \"Event\"(id,\"isIndexable\") VALUES ('legacy_true',true),('legacy_false',false);",
 migration,
 'INSERT INTO "Event"(id) VALUES (\'manual\');',
 sqlFor(tc,'tc','first'),sqlFor(tep,'tep','first'),
 'SELECT id||\':\'||title||\':\'||"seoImportPending" FROM "Event" WHERE id IN (\'tc\',\'tep\') ORDER BY id;',
 sqlFor(tc,'tc','second'),sqlFor(tep,'tep','second'),sqlFor(tc,'legacy_true','legacy updated'),sqlFor(tep,'legacy_false','legacy updated'),
 'SELECT id||\':\'||coalesce(title,\'manual\')||\':\'||coalesce("seoImportPending"::text,\'NULL\')||\':\'||"isIndexable" FROM "Event" ORDER BY id;',
].join('\n');
const container=process.env.SEO_TEST_PG_CONTAINER;
assert.ok(container&&/^seo-import-residual-[0-9]+$/.test(container),'dedicated local fixture container only');
const proc=spawnSync('docker',['exec','-i',container,'psql','-X','-U','postgres','-d','postgres','-Atq','-v','ON_ERROR_STOP=1'],{input:sql,encoding:'utf8'});
assert.equal(proc.status,0,proc.stderr);
assert.deepEqual(proc.stdout.trim().split(/\r?\n/),['tc:first:true','tep:first:true','legacy_false:legacy updated:NULL:false','legacy_true:legacy updated:NULL:true','manual:manual:NULL:true','tc:second:true:true','tep:second:true:true']);
console.log('PASS: both real writer statements, legacy true/false + manual untouched, first/second states verified.');
