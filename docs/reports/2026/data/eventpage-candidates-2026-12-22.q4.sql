\pset pager off
CREATE TEMP TABLE ep_dup_groups AS
WITH first_ev AS (
  SELECT DISTINCT ON (l."eventPageId") l."eventPageId" AS page_id, l."eventId" AS event_id
  FROM "EventPageEvent" l
  ORDER BY l."eventPageId", l.position, l."createdAt"
),
k AS (
  SELECT p.id AS page_id, p.status, p."isIndexable", p."publishedAt",
         coalesce(e."primaryCityId",'') AS city_id,
         coalesce(e."venueId",'') AS venue_id,
         lower(btrim(coalesce(e.title,''))) AS norm_title,
         coalesce(c.title,'') AS city, coalesce(v.title,'') AS venue
  FROM "EventPage" p
  LEFT JOIN first_ev fe ON fe.page_id = p.id
  LEFT JOIN "Event" e ON e.id = fe.event_id
  LEFT JOIN "City" c ON c.id = e."primaryCityId"
  LEFT JOIN "Venue" v ON v.id = e."venueId"
)
SELECT city_id, city, venue_id, venue, norm_title,
  count(*) AS pages_total,
  count(*) FILTER (WHERE status='DRAFT') AS pages_draft,
  count(*) FILTER (WHERE status='READY' AND "publishedAt" IS NOT NULL AND "isIndexable") AS pages_indexable,
  count(*) FILTER (WHERE status='READY' AND "publishedAt" IS NOT NULL AND NOT "isIndexable") AS pages_ready_noindex,
  string_agg(page_id, '|' ORDER BY page_id) AS page_ids
FROM k
GROUP BY 1,2,3,4,5
HAVING count(*) > 1;
\copy (SELECT * FROM ep_dup_groups ORDER BY pages_total DESC, norm_title) TO STDOUT WITH CSV HEADER
