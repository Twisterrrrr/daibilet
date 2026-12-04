import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const root=process.cwd();
const dir=path.join(root,'data/ticketscloud/editorial');
const backupFile='active-rewrites-indexability-before-apply-2026-11-27.json';
const resultFile='active-rewrites-indexability-production-result-2026-11-27.json';
const apply=process.argv.includes('--apply');
for(const line of fs.readFileSync(path.join(root,'.env'),'utf8').split(/\r?\n/)){const t=line.trim();if(!t||t.startsWith('#'))continue;const i=t.indexOf('=');if(i>0)process.env[t.slice(0,i).trim()]=t.slice(i+1).trim().replace(/^['"]|['"]$/g,'');}
const url=new URL(process.env.DATABASE_URL||'');if(url.pathname.endsWith('/daibilet_baseline')){url.hostname='127.0.0.1';url.port='5433';url.pathname='/daibilet';}
if(url.hostname!=='127.0.0.1'||url.port!=='5433'||url.pathname!=='/daibilet')throw new Error('Refusing non-production DB');process.env.DATABASE_URL=url.toString();
const {createDb}=await import(pathToFileURL(path.join(root,'apps/backend/src/db.js')).href);
const {updateAdminEventPage}=await import(pathToFileURL(path.join(root,'apps/backend/src/event-pages.js')).href);
const db=createDb(root);
const selectPages=`SELECT p.id,p.slug,p.title,p.summary,p."heroImageUrl",p.content,p."seoH1",p."seoTitle",p."seoDescription",p."canonicalPath",p.status,p."isIndexable",p."publishedAt",p."tourGroupId",
COALESCE((SELECT jsonb_agg(jsonb_build_object('eventId',l."eventId",'position',l.position,'role',l.role) ORDER BY l.position,l."createdAt") FROM "EventPageEvent" l WHERE l."eventPageId"=p.id),'[]'::jsonb) links,
COALESCE((SELECT jsonb_agg(jsonb_build_object('path',r.path,'kind',r.kind,'source',r.source) ORDER BY r.path) FROM "EventPageRoute" r WHERE r."eventPageId"=p.id),'[]'::jsonb) routes,
(SELECT count(*)::int FROM "EventPageRevision" v WHERE v."eventPageId"=p.id) revisions,
(SELECT count(DISTINCT e.id)::int FROM "EventPageEvent" l JOIN "Event" e ON e.id=l."eventId" WHERE l."eventPageId"=p.id AND EXISTS(SELECT 1 FROM "EventOffer" o WHERE o."eventId"=e.id AND o.active IS TRUE) AND EXISTS(SELECT 1 FROM "EventSession" s WHERE s."eventId"=e.id AND s."isActive" IS NOT FALSE AND s."cancelledAt" IS NULL AND s."archivedAt" IS NULL AND s."startsAt">=now() AND lower(coalesce(s."sourceStatus",'')) NOT IN ('widget_blocked','paused','suspended','stopped','cancelled','canceled','draft','hidden','stand_by','closed','sales_closed','sale_closed','not_for_sale'))) activeSaleable
FROM "EventPage" p WHERE p.status='READY' AND p."publishedAt" IS NOT NULL AND p."isIndexable" IS FALSE AND p.content->'activeEditorialText'->>'status'='ACTIVE_EDITORIAL_REWRITE' ORDER BY p.slug`;
try{
 const identity=await db.query('SELECT current_database() database,now() checked_at');if(identity.rows[0].database!=='daibilet')throw new Error('Wrong production database');
 const found=await db.query(selectPages);const pages=found.rows;
 if(pages.length<200||pages.length>220)throw new Error(`Expected about 200 eligible active rewrites, found ${pages.length}; stop for a fresh audit`);
 const problems=[];
 for(const p of pages){if(!Array.isArray(p.content?.sections)||!p.content.sections.length)problems.push(`${p.slug}: missing editorial sections`);if(!p.links.length)problems.push(`${p.slug}: no linked events`);if(p.canonicalPath&&p.canonicalPath!==`/events/${p.slug}`)problems.push(`${p.slug}: non-self canonical ${p.canonicalPath}`);if(!(p.routes||[]).some(r=>r.path===`/events/${p.slug}`))problems.push(`${p.slug}: missing public route`);}
 if(problems.length)throw new Error(`Preflight failed:\n${problems.join('\n')}`);
 const backup={database:'daibilet',checkedAt:identity.rows[0].checked_at,createdAt:new Date().toISOString(),count:pages.length,pages};
 if(!apply){fs.writeFileSync(path.join(dir,backupFile),JSON.stringify(backup,null,2)+'\n');console.log(JSON.stringify({mode:'preflight',database:'daibilet',pages:pages.length,withFutureSaleable:pages.filter(p=>p.activeSaleable>0).length,withoutFutureSaleable:pages.filter(p=>p.activeSaleable===0).length,canonicalSelfOrUnset:pages.length,routePresent:pages.length,backupFile},null,2));}
 else {
  const saved=JSON.parse(fs.readFileSync(path.join(dir,backupFile),'utf8'));if(saved.database!=='daibilet'||saved.count!==pages.length)throw new Error('Missing/invalid pre-apply backup');
  const savedById=new Map(saved.pages.map(p=>[p.id,p]));
  const output={database:'daibilet',appliedAt:new Date().toISOString(),changed:[],linksAndRoutesChanged:false};
  await db.transaction(async({query})=>{
   const txdb={query,transaction:(fn)=>fn({query})};
   for(const expected of pages){
    const current=(await query('SELECT * FROM "EventPage" WHERE id=$1 FOR UPDATE',[expected.id])).rows[0];
    const before=savedById.get(expected.id);
    if(!current||!before||current.slug!==expected.slug||current.status!=='READY'||current.isIndexable!==false||!current.publishedAt||current.content?.activeEditorialText?.status!=='ACTIVE_EDITORIAL_REWRITE')throw new Error(`Page changed before indexability update: ${expected.slug}`);
    const linkNow=await query('SELECT "eventId",position,role FROM "EventPageEvent" WHERE "eventPageId"=$1 ORDER BY position,"createdAt"',[expected.id]);
    if(JSON.stringify(linkNow.rows.map(x=>({eventId:x.eventId,position:x.position,role:x.role})))!==JSON.stringify(before.links.map(x=>({eventId:x.eventId,position:x.position,role:x.role}))))throw new Error(`Event links changed: ${expected.slug}`);
    const canonical=`/events/${expected.slug}`;
    if(current.canonicalPath&&current.canonicalPath!==canonical)throw new Error(`Canonical changed before update: ${expected.slug}`);
    const updated=await updateAdminEventPage(txdb,expected.id,{slug:current.slug,title:current.title,summary:current.summary,heroImageUrl:current.heroImageUrl,content:current.content,seoH1:current.seoH1,seoTitle:current.seoTitle,seoDescription:current.seoDescription,canonicalPath:canonical,status:'READY',isIndexable:true,changeNote:'Индексация активного редакционного рерайта; URL и связи событий сохранены'},null);
    if(!updated||updated.status!=='READY'||updated.isIndexable!==true||updated.canonicalPath!==canonical||updated.content?.activeEditorialText?.status!=='ACTIVE_EDITORIAL_REWRITE')throw new Error(`Indexability update failed: ${expected.slug}`);
    output.changed.push({id:expected.id,slug:expected.slug,canonicalPath:canonical,status:updated.status,isIndexable:updated.isIndexable,publishedAt:updated.publishedAt,linkedEvents:before.links.length,activeSaleable:expected.activeSaleable});
   }
  });
  const after=await db.query(`SELECT p.id,p.slug,p.status,p."isIndexable",p."publishedAt",p."canonicalPath",p.content,COALESCE((SELECT jsonb_agg(l."eventId" ORDER BY l.position,l."createdAt") FROM "EventPageEvent" l WHERE l."eventPageId"=p.id),'[]'::jsonb) links FROM "EventPage" p WHERE p.id=ANY($1::text[])`,[pages.map(p=>p.id)]);
  if(after.rows.length!==pages.length)throw new Error(`Post-apply count ${after.rows.length}/${pages.length}`);
  for(const p of after.rows){const old=savedById.get(p.id);const ids=p.links.map(String).sort(),prev=old.links.map(x=>String(x.eventId)).sort();if(p.status!=='READY'||!p.isIndexable||!p.publishedAt||p.canonicalPath!==`/events/${p.slug}`||p.content?.activeEditorialText?.status!=='ACTIVE_EDITORIAL_REWRITE'||ids.join('|')!==prev.join('|'))throw new Error(`Post-apply verification failed: ${p.slug}`);}
  output.complete=true;output.counts={updated:output.changed.length,indexable:after.rows.filter(x=>x.isIndexable).length,pagesWithFutureSaleable:pages.filter(p=>p.activeSaleable>0).length,pagesWithoutFutureSaleable:pages.filter(p=>p.activeSaleable===0).length};
  fs.writeFileSync(path.join(dir,resultFile),JSON.stringify(output,null,2)+'\n');console.log(JSON.stringify({mode:'applied',...output.counts,resultFile},null,2));
 }
}finally{await db.close()}
