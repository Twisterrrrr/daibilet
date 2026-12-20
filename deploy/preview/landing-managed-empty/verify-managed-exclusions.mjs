import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const read = (name) => fs.readFileSync(path.join(repo,'apps/backend/src',name),'utf8');
const gitDto=read('dto.js'), gitWrapper=read('public-landing.dto.ts'), gitHandler=read('public-home-landing-handler.ts');
function fn(text,name){
  const start=text.indexOf('async function '+name+'(');
  assert.ok(start>=0,name);
  const end=text.indexOf('\n}',start);
  assert.ok(end>=0,name);
  return text.slice(start,end+2);
}
const cases=[
  {name:'known-active-all-excluded',slug:'new-year',managed:true,excluded:true,expected:[],fallback:0,queries:3},
  {name:'unknown-rule',slug:'fixture-unknown',managed:false,excluded:false,expected:null,fallback:1,queries:0},
  {name:'known-no-managed-row',slug:'new-year',managed:false,excluded:false,expected:['fixture-card-excluded'],fallback:0,queries:1},
];
function database(c) {
  const sql=new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE "Landing"(id text,slug text,"isActive" boolean,title text); CREATE TABLE "SeoMeta" ("entityType" text,"entityId" text,title text,description text,h1 text,"canonicalUrl" text,robots text,"ogTitle" text,"ogDescription" text,"ogImageUrl" text); CREATE TABLE "LandingMatch"("landingId" text,"eventId" text,reasons json); CREATE TABLE "LandingContentBlock"("landingId" text,id text,type text,variant text,title text,subtitle text,eyebrow text,body text,"richTextJson" text,payload text,"assetUrl" text,"mobileAssetUrl" text,"isEnabled" boolean,"sortOrder" int);');
  if(c.managed)sql.prepare('INSERT INTO "Landing" VALUES(?,?,true,?)').run('managed-row','new-year','Editorial New Year');
  if(c.excluded)sql.prepare('INSERT INTO "LandingMatch" VALUES(?,?,?)').run('managed-row','fixture-event-hidden',JSON.stringify({manualStatus:'EXCLUDED'}));
  sql.exec('PRAGMA query_only = true');
  const queries=[];
  return {sql,queries,async query(query,args) {
    assert.match(query.trim(),/^select\b/i,'exact builder only reads fixture tables');
    queries.push(query.match(/from "([^"]+)"/i)?.[1]);
    const rows=sql.prepare(query.replaceAll('$1','?')).all(...args).map(row=>({...row,...(row.reasons?{reasons:JSON.parse(row.reasons)}:{})}));
    return {rows};
  }};
}
const send=(res,payload,opts=200,legacy={})=>{
  let status=typeof opts==='number'?opts:opts.statusCode||200;
  res.writeHead(status,{'content-type':'application/json',...(legacy['cache-control']?legacy:opts.cacheControl?{'cache-control':opts.cacheControl}:{})});res.end(JSON.stringify(payload));
};
function context(database) {
  const counts={calls:{managed:0,legacy:0},catalogLoads:0};
  const rule={slug:'new-year',title:'New Year',subtitle:'Fixtures'};
  const seed={id:'fixture-card-excluded',groupEventIds:['fixture-event-hidden'],city:'Moscow',venue:'Venue',category:'Events',priceFrom:500,priceTo:500};
  const select=(rows)=>({matchedSessions:rows,pageSessions:rows,matchCount:rows.length});
  const countBy=(items)=>Object.fromEntries(items.map(x=>[x,1]));
  const symbols={
    db:database, sendPublicJson:send, withPublicResponseCache:(_key,read)=>read(),
    resolveLandingRuleBySlug:(s)=>s===rule.slug?rule:null, publicCatalogSessions:async()=>{counts.catalogLoads++;return [seed];},
    scopePublicCatalogSessions:(rows,city)=>{assert.equal(city,'');return rows;},isPublicCatalogExcludedMuseumAdmission:()=>false,
    sessionGroupIds:(s)=>s.groupEventIds,matchesLandingRule:(s,r)=>s===seed&&r===rule,sessionMatchesLandingSchedule:()=>true,
    filterSessionsForLandingRule:(rows,r)=>rows.filter(s=>s===seed&&r===rule),applyLandingScheduleToSession:(s)=>s,
    selectLandingPageSessions:select,selectLandingScheduleSessions:select,toPublicCatalogListItem:(s)=>s,
    MIN_DISPLAY_PRICE_RUB:100,countBy,mapLandingRecord:(record,r)=>({title:record?.title??r.title,subtitle:r.subtitle,isIndexable:true}),
    mapLandingSeo:(_record,r)=>({title:r.title}),landingTypeForRule:()=> 'fixture',buildPublicLandings:()=>[],
    mapLandingBlock:(x)=>x,buildDefaultLandingBlocks:()=>[],
  };
  const ctx=vm.createContext(symbols);
  const managed=vm.runInContext('('+fn(gitDto,'buildPublicLandingPageManaged')+')',ctx);
  const legacy=vm.runInContext('('+fn(gitDto,'buildPublicLandingPage')+')',ctx);
  symbols.buildPublicLandingPageManaged=(...args)=>{counts.calls.managed++;return managed(...args);};
  symbols.buildPublicLandingPage=(...args)=>{counts.calls.legacy++;return legacy(...args);};
  Object.assign(ctx,symbols);
  return {ctx,symbols,counts};
}
async function handler(db) {
  const {ctx,symbols,counts}=context(db);
  async function mod(code,identifier,deps){
    const m=new vm.SourceTextModule(stripTypeScriptTypes(code),{context:ctx,identifier,initializeImportMeta(meta){meta.url=identifier;}});
    await m.link((spec)=>{
      const record=deps[spec]; if(!record)throw new Error(spec);
      return new vm.SyntheticModule(Object.keys(record),function(){for(const [k,v] of Object.entries(record))this.setExport(k,v);},{context:ctx});
    });await m.evaluate();return m.namespace;
  }
  const wrapper=await mod(gitWrapper, pathToFileURL(path.join(repo,'apps/backend/src/public-landing.dto.ts')).href, {
    'node:path':{default:path},'node:url':{fileURLToPath},
    './db.js':{createDb:()=>db}, './dto.js':{
      buildPublicLandingPage:symbols.buildPublicLandingPage, buildPublicLandingPageManaged:symbols.buildPublicLandingPageManaged,
      buildPublicLandingsCatalog:()=>{throw new Error('Unrelated catalog route');},
    },
  });
  const router=await mod(gitHandler,pathToFileURL(path.join(repo,'apps/backend/src/public-home-landing-handler.ts')).href,{
    './http.js':{sendPublicJson:send}, './routing.js':{matchPath:(u,r)=>u.match(r)?.slice(1)},
    './public-landing-page-sessions.js':{parseLandingScheduleDay:()=>{throw new Error('Dated out of scope');}},
  });
  const handle=router.createPublicHomeLandingRouteHandler({buildLanding:wrapper.buildPublicLandingPageDto});
  return {counts,route:async(req,res,url)=>assert.equal(await handle({method:req.method,pathname:url.pathname,searchParams:url.searchParams,response:res}),true)};
}
const proof=[];
for(const c of cases){
  const db=database(c);
  const {counts,route}=await handler(db);
  const server=http.createServer((req,res)=>route(req,res,new URL(req.url,'http://127.0.0.1')).catch(e=>{send(res,{error:e.stack},500);}));
  await new Promise((r,j)=>server.once('error',j).listen(0,'127.0.0.1',r));
  try{
    const rsp=await fetch('http://127.0.0.1:'+server.address().port+'/api/public/landings/'+c.slug);
    const body=await rsp.json();
    assert.equal(rsp.status,200,JSON.stringify(body));
    const ids=body===null?null:body.sessions.map(s=>s.id);
    assert.deepEqual(ids,c.expected);
    assert.equal(body?.stats.events??null,ids?.length??null);
    assert.deepEqual(counts.calls,{managed:1,legacy:c.fallback});
    assert.equal(db.queries.length,c.queries);
    assert.equal(counts.catalogLoads,c.queries===0?0:1,'managed result must not scan the catalog twice');
    proof.push({case:c.name,status:rsp.status,ids,events:body?.stats.events??null,calls:counts.calls,catalogLoads:counts.catalogLoads,queries:db.queries});
  }finally{await new Promise(r=>server.close(r));db.sql.close();}
}
console.log(JSON.stringify({isolation:'SQLite :memory: per request; exact SQL and route with synthetic fixture dependencies; loopback only',proof},null,2));
