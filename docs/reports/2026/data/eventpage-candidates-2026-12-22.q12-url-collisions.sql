\pset pager off
CREATE TEMP TABLE d AS SELECT id, slug FROM "EventPage" WHERE status = 'DRAFT';

CREATE TEMP TABLE collisions AS
-- candidate URL /events/<slug> equals an existing public Event slug (slot page)
SELECT d.id AS page_id, d.slug, 'EVENT_SLUG_COLLISION' AS kind, e.id AS detail
FROM d JOIN "Event" e ON lower(e.slug) = lower(d.slug)
UNION ALL
-- route path of another page
SELECT d.id, d.slug, 'ROUTE_PATH_COLLISION', r."eventPageId"
FROM d JOIN "EventPageRoute" r ON lower(r.path) = lower('/events/' || d.slug) AND r."eventPageId" <> d.id
UNION ALL
-- another READY+indexable EventPage already owns this slug (case-insensitive)
SELECT d.id, d.slug, 'INDEXABLE_SLUG_COLLISION', p.id
FROM d JOIN "EventPage" p ON lower(p.slug) = lower(d.slug) AND p.id <> d.id
  AND p.status = 'READY' AND p."isIndexable" AND p."publishedAt" IS NOT NULL
UNION ALL
-- another READY+indexable page already owns /events/<slug> path
SELECT d.id, d.slug, 'INDEXABLE_PATH_COLLISION', p.id
FROM d JOIN "EventPageRoute" r ON lower(r.path) = lower('/events/' || d.slug)
JOIN "EventPage" p ON p.id = r."eventPageId" AND p.id <> d.id
  AND p.status = 'READY' AND p."isIndexable" AND p."publishedAt" IS NOT NULL
UNION ALL
-- primary event slug equals candidate slug (self URL competition)
SELECT d.id, d.slug, 'PRIMARY_EVENT_SLUG_SAME', e.id
FROM d
JOIN "EventPageEvent" l ON l."eventPageId" = d.id AND l.position = 0
JOIN "Event" e ON e.id = l."eventId" AND lower(e.slug) = lower(d.slug);
\copy (SELECT * FROM collisions ORDER BY kind, slug) TO STDOUT WITH CSV HEADER
