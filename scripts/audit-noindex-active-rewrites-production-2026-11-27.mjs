import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const root=process.cwd();
for(const line of fs.readFileSync(path.join(root,'.env'),'utf8').split(/\r?\n/)){const t=line.trim();if(!t||t.startsWith('#'))continue;const i=t.indexOf('=');if(i>0)process.env[t.slice(0,i).trim()]=t.slice(i+1).trim().replace(/^['"]|['"]$/g,'');}
const url=new URL(process.env.DATABASE_URL||'');if(url.pathname.endsWith('/daibilet_baseline')){url.hostname='127.0.0.1';url.port='5433';url.pathname='/daibilet';}if(url.hostname!=='127.0.0.1'||url.port!=='5433'||url.pathname!=='/daibilet')throw Error('Refusing non-production DB');process.env.DATABASE_URL=url.toString();
const {createDb}=await import(pathToFileURL(path.join(root,'apps/backend/src/db.js')).href);const db=createDb(root);
try{const identity=await db.query('select current_database() as database,now() as checked_at');if(identity.rows[0].database!=='daibilet')throw Error('Wrong database');
const r=await db.query(`SELECT p.id,p.slug,p.title,p.status,p."isIndexable",p."publishedAt",p."canonicalPath",p.content,
COALESCE((SELECT jsonb_agg(jsonb_build_object('eventId',l."eventId",'title',e.title,'city',c.title,'eventSlug',e.slug) ORDER BY l.position,l."createdAt") FROM "EventPageEvent" l JOIN "Event" e ON e.id=l."eventId" LEFT JOIN "City" c ON c.id=e."primaryCityId" WHERE l."eventPageId"=p.id),'[]'::jsonb) links,
(SELECT count(DISTINCT e.id)::int FROM "EventPageEvent" l JOIN "Event" e ON e.id=l."eventId" WHERE l."eventPageId"=p.id AND EXISTS(SELECT 1 FROM "EventOffer" o WHERE o."eventId"=e.id AND o.active IS TRUE) AND EXISTS(SELECT 1 FROM "EventSession" s WHERE s."eventId"=e.id AND s."isActive" IS NOT FALSE AND s."cancelledAt" IS NULL AND s."archivedAt" IS NULL AND s."startsAt">=now() AND lower(coalesce(s."sourceStatus",'')) NOT IN ('widget_blocked','paused','suspended','stopped','cancelled','canceled','draft','hidden','stand_by','closed','sales_closed','sale_closed','not_for_sale'))) active_saleable,
COALESCE((SELECT jsonb_agg(jsonb_build_object('path',r.path,'kind',r.kind,'source',r.source) ORDER BY r.path) FROM "EventPageRoute" r WHERE r."eventPageId"=p.id),'[]'::jsonb) routes
FROM "EventPage" p WHERE p.status='READY' AND p."publishedAt" IS NOT NULL AND p."isIndexable" IS FALSE AND p.content->'activeEditorialText'->>'status'='ACTIVE_EDITORIAL_REWRITE' ORDER BY p.slug`);
const pages=r.rows.map(p=>({...p,hasRewrite:Array.isArray(p.content?.sections)&&p.content.sections.length>0,canonicalOk:!p.canonicalPath||p.canonicalPath===`/events/${p.slug}`,hasRoute:(p.routes||[]).some(x=>x.path===`/events/${p.slug}`)}));
const counts={pages:pages.length,withLiveSaleable:pages.filter(p=>p.active_saleable>0).length,withoutLiveSaleable:pages.filter(p=>p.active_saleable===0).length,canonicalSelfOrUnset:pages.filter(p=>p.canonicalOk).length,canonicalMismatch:pages.filter(p=>!p.canonicalOk).length,hasRewrite:pages.filter(p=>p.hasRewrite).length,hasPublicRoute:pages.filter(p=>p.hasRoute).length};
const out={database:identity.rows[0].database,checkedAt:identity.rows[0].checked_at,counts,pages};fs.writeFileSync(path.join(root,'data/ticketscloud/editorial/noindex-active-rewrites-audit-production-2026-11-27.json'),JSON.stringify(out,null,2)+'\n');console.log(JSON.stringify(counts,null,2));
}finally{await db.close()}
