\pset pager off
CREATE TEMP TABLE ep_candidate_sources AS
SELECT l."eventPageId" AS page_id,
       string_agg(DISTINCT coalesce(sl."sourceUrl",''), ' | ') FILTER (WHERE coalesce(sl."sourceUrl",'') <> '') AS source_urls,
       string_agg(DISTINCT coalesce(sl."externalId",''), ' | ') FILTER (WHERE coalesce(sl."externalId",'') <> '') AS external_ids,
       string_agg(DISTINCT coalesce(sl."metaExternalId",''), ' | ') FILTER (WHERE coalesce(sl."metaExternalId",'') <> '') AS meta_external_ids
FROM "EventPageEvent" l
JOIN "EventPage" p ON p.id = l."eventPageId" AND p.status = 'DRAFT'
LEFT JOIN "EventSourceLink" sl ON sl."eventId" = l."eventId"
GROUP BY 1;
\copy (SELECT * FROM ep_candidate_sources) TO STDOUT WITH CSV HEADER
