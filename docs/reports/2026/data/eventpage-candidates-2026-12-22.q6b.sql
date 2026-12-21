\pset pager off
CREATE TEMP TABLE ep_multi AS
SELECT p.id AS page_id,
       count(*) AS linked_events,
       count(DISTINCT coalesce(e."primaryCityId",'')) AS cities,
       count(DISTINCT coalesce(e."venueId",'')) AS venues
FROM "EventPage" p
JOIN "EventPageEvent" l ON l."eventPageId" = p.id
LEFT JOIN "Event" e ON e.id = l."eventId"
WHERE p.status = 'DRAFT'
GROUP BY 1
HAVING count(*) > 1;
\copy (SELECT * FROM ep_multi) TO STDOUT WITH CSV HEADER
