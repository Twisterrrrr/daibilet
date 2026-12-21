\pset pager off
CREATE TEMP TABLE ep_primary AS
SELECT DISTINCT ON (l."eventPageId") l."eventPageId" AS page_id, l."eventId" AS event_id
FROM "EventPageEvent" l
JOIN "EventPage" p ON p.id = l."eventPageId" AND p.status = 'DRAFT'
ORDER BY l."eventPageId", l.position, l."createdAt";

CREATE TEMP TABLE ep_link AS
SELECT pr.page_id, s.code::text AS code, sl."externalId" AS external_id, sl."metaExternalId" AS meta_external_id
FROM ep_primary pr
JOIN "EventSourceLink" sl ON sl."eventId" = pr.event_id
JOIN "Source" s ON s.id = sl."sourceId";

CREATE TEMP TABLE ep_dup_signal AS
SELECT page_id, 'EXTERNAL_ID_COLLISION' AS signal, code || ':' || external_id AS key
FROM ep_link
WHERE (code, external_id) IN (SELECT code, external_id FROM ep_link GROUP BY 1,2 HAVING count(DISTINCT page_id) > 1)
UNION
SELECT page_id, 'META_EXTERNAL_ID_COLLISION' AS signal, code || ':' || meta_external_id AS key
FROM ep_link
WHERE coalesce(meta_external_id,'') <> '' AND (code, meta_external_id) IN (SELECT code, meta_external_id FROM ep_link WHERE coalesce(meta_external_id,'') <> '' GROUP BY 1,2 HAVING count(DISTINCT page_id) > 1);

CREATE TEMP TABLE ep_dup_signal_pages AS
SELECT d.page_id, d.signal, d.key, p.status, p."isIndexable", (p."publishedAt" IS NOT NULL) AS published
FROM ep_dup_signal d JOIN "EventPage" p ON p.id = d.page_id;
\copy (SELECT * FROM ep_dup_signal_pages ORDER BY key, page_id) TO STDOUT WITH CSV HEADER
