\pset pager off
CREATE TEMP TABLE ep_candidates AS
WITH drafts AS (
  SELECT p.id, p.slug, p."createdAt", p."updatedAt", p.summary, p.content, p."seoTitle"
  FROM "EventPage" p
  WHERE p.status = 'DRAFT'
),
prim AS (
  SELECT l."eventPageId" AS page_id, l."eventId" AS event_id, l.position,
         row_number() OVER (PARTITION BY l."eventPageId" ORDER BY l.position, l."createdAt") AS rn
  FROM "EventPageEvent" l
  WHERE l."eventPageId" IN (SELECT id FROM drafts)
),
cnt AS (SELECT page_id, count(*) AS linked_events FROM prim GROUP BY 1),
fe AS (SELECT page_id, event_id FROM prim WHERE rn = 1),
draft_events AS (SELECT DISTINCT event_id FROM fe),
ev_sources AS (
  SELECT l."eventId" AS event_id, string_agg(DISTINCT s.code::text, '+' ORDER BY s.code::text) AS sources
  FROM "EventSourceLink" l JOIN "Source" s ON s.id = l."sourceId"
  WHERE l."eventId" IN (SELECT event_id FROM draft_events)
  GROUP BY 1
),
ev_sessions AS (
  SELECT s."eventId" AS event_id,
    count(*) AS sessions_total,
    count(*) FILTER (WHERE s."isActive" IS NOT FALSE AND s."cancelledAt" IS NULL AND s."startsAt" IS NOT NULL AND s."startsAt" >= now() - interval '15 minutes') AS sessions_future,
    count(*) FILTER (WHERE s."isActive" IS NOT FALSE AND s."cancelledAt" IS NULL AND s."startsAt" IS NOT NULL AND s."startsAt" >= now() - interval '15 minutes' AND lower(coalesce(s."sourceStatus",'')) NOT IN ('widget_blocked','paused','suspended','stopped','cancelled','canceled','draft','hidden','stand_by','closed','sales_closed','sale_closed','not_for_sale')) AS sessions_future_sellable
  FROM "EventSession" s
  WHERE s."eventId" IN (SELECT event_id FROM draft_events)
  GROUP BY 1
),
ev_offers AS (
  SELECT o."eventId" AS event_id, count(*) AS active_offers
  FROM "EventOffer" o
  WHERE o.active IS NOT FALSE AND o."eventId" IN (SELECT event_id FROM draft_events)
  GROUP BY 1
)
SELECT
  d.id AS candidate_id,
  d.slug AS candidate_slug,
  to_char(d."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS created_utc,
  to_char(d."updatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS updated_utc,
  pp.linked_events,
  coalesce(e.id,'') AS event_id,
  coalesce(e.title,'') AS event_title,
  coalesce(e.slug,'') AS event_slug,
  coalesce(e.status::text,'') AS event_status,
  coalesce(e.kind::text,'') AS event_kind,
  coalesce(e."sourceStatus",'') AS event_source_status,
  length(coalesce(e.description,'')) AS desc_len,
  length(coalesce(eo.description,'')) AS override_desc_len,
  length(coalesce(eo."shortDescription",'')) AS override_short_len,
  (e."categoryId" IS NOT NULL) AS has_category,
  (e."primarySubcategoryId" IS NOT NULL) AS has_subcategory,
  (coalesce(e."imageUrl", eo."imageUrl") IS NOT NULL) AS has_image,
  coalesce(c.title,'') AS city,
  coalesce(v.title,'') AS venue,
  coalesce(v.address,'') AS venue_address,
  coalesce(src.sources,'') AS sources,
  coalesce(sess.sessions_total,0) AS sessions_total,
  coalesce(sess.sessions_future,0) AS sessions_future,
  coalesce(sess.sessions_future_sellable,0) AS sessions_future_sellable,
  coalesce(off.active_offers,0) AS active_offers,
  length(coalesce(d.summary,'')) AS page_summary_len,
  (d.content->'sections' IS NOT NULL AND jsonb_typeof(d.content->'sections')='array' AND jsonb_array_length(d.content->'sections')>0) AS page_has_sections
FROM drafts d
LEFT JOIN cnt pp ON pp.page_id = d.id
LEFT JOIN fe ON fe.page_id = d.id
LEFT JOIN "Event" e ON e.id = fe.event_id
LEFT JOIN "EventOverride" eo ON eo."eventId" = e.id
LEFT JOIN "City" c ON c.id = e."primaryCityId"
LEFT JOIN "Venue" v ON v.id = e."venueId"
LEFT JOIN ev_sources src ON src.event_id = e.id
LEFT JOIN ev_sessions sess ON sess.event_id = e.id
LEFT JOIN ev_offers off ON off.event_id = e.id
ORDER BY d."createdAt" ASC, d.id;
\copy (SELECT * FROM ep_candidates) TO STDOUT WITH CSV HEADER
