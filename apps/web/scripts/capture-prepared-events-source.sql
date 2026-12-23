\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL lock_timeout='100ms';
SET LOCAL statement_timeout='2500ms';
SET LOCAL transaction_timeout='16s';
SET LOCAL jit=off;
SET LOCAL max_parallel_workers_per_gather=0;
SET LOCAL timezone='UTC';
SELECT (count(*)=1 AND bool_and(octet_length(dto) BETWEEN 1 AND 41943040)) AS native_ok FROM catalog_pointer.active_snapshot
\gset
\if :native_ok
SELECT json_build_array('M',pg_current_snapshot()::text,to_char(transaction_timestamp(),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),current_setting('transaction_isolation'),current_setting('transaction_read_only'),epoch::text,checksum,NULL,octet_length(dto)) FROM catalog_pointer.active_snapshot;
SELECT json_build_array('N',dto) FROM catalog_pointer.active_snapshot;
WITH cards AS MATERIALIZED (
 SELECT value AS card FROM catalog_pointer.active_snapshot s CROSS JOIN LATERAL jsonb_array_elements((s.dto::jsonb)->'sessions')
), targets AS MATERIALIZED (
 SELECT card FROM cards WHERE card->>'purchaseProvider' IN ('TICKETSCLOUD','TEPLOHOD') AND coalesce(jsonb_array_length(card->'upcomingSlots'),0)<4
), ids AS MATERIALIZED (
 SELECT DISTINCT value AS id FROM targets t CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN coalesce(jsonb_array_length(t.card->'groupEventIds'),0)>0 THEN t.card->'groupEventIds' ELSE jsonb_build_array(t.card->>'id') END)
)
SELECT jsonb_agg(id ORDER BY id) AS ids,(count(*) BETWEEN 1 AND 8192 AND bool_and(id IS NOT NULL AND length(id) BETWEEN 1 AND 128)) AS ids_ok FROM ids
\gset
\if :ids_ok
SELECT json_build_array('E',e.id,e.slug,to_char(e."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) FROM public."Event" e WHERE e.slug IS NOT NULL AND btrim(e.slug)<>'' LIMIT 262145;
SELECT json_build_array('O',o."eventId",to_char(o."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) FROM public."EventOverride" o JOIN public."Event" e ON e.id=o."eventId" WHERE e.slug IS NOT NULL AND btrim(e.slug)<>'' LIMIT 100001;
SELECT json_build_array('P',p.slug,to_char(p."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),to_char(p."publishedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) FROM public."EventPage" p WHERE p.status='READY' AND p."publishedAt" IS NOT NULL AND p."isIndexable" IS TRUE AND EXISTS(SELECT 1 FROM public."EventPageEvent" l WHERE l."eventPageId"=p.id) ORDER BY p.slug ASC LIMIT 8193;
SELECT json_build_array('H',s.id,s."eventId",to_char(s."startsAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),to_char(s."endsAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),s."sourceStatus",s."isActive",to_char(s."cancelledAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) FROM public."EventSession" s WHERE s."eventId"=ANY(ARRAY(SELECT jsonb_array_elements_text(:'ids'::jsonb))) AND s."isActive" AND s."cancelledAt" IS NULL AND (s."startsAt">=transaction_timestamp() OR s."endsAt">=transaction_timestamp()) ORDER BY s."startsAt" ASC NULLS LAST,s.id ASC LIMIT 100001;
SELECT json_build_array('L',e.id,src.code) FROM public."Event" e LEFT JOIN LATERAL (SELECT link."sourceId" FROM public."ProviderLink" link WHERE link."eventId"=e.id AND link."entityKind"='EVENT' ORDER BY link."updatedAt" DESC,link.id DESC LIMIT 1) winner ON true LEFT JOIN public."Source" src ON src.id=winner."sourceId" WHERE e.id=ANY(ARRAY(SELECT jsonb_array_elements_text(:'ids'::jsonb))) ORDER BY e.id LIMIT 8193;
SELECT json_build_array('T',pg_current_snapshot()::text);
COMMIT;
\echo CUT_COMMITTED
\else
ROLLBACK;
\echo CUT_REJECTED_ID_BOUND
\endif
\else
ROLLBACK;
\echo CUT_REJECTED_NATIVE_BOUND
\endif
