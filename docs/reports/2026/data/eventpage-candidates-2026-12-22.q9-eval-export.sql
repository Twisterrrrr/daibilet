\pset pager off
CREATE TEMP TABLE d_pages AS
SELECT p.id, p.slug, p.summary, p.content
FROM "EventPage" p WHERE p.status = 'DRAFT';

CREATE TEMP TABLE d_links AS
SELECT l."eventPageId" AS page_id, l."eventId" AS event_id, l.position, l."createdAt"
FROM "EventPageEvent" l JOIN d_pages p ON p.id = l."eventPageId";

CREATE TEMP TABLE d_events AS
SELECT
  l.page_id, l.position,
  e.id AS event_id,
  e.status::text AS status,
  e.kind::text AS kind,
  btrim(coalesce(e.title,'')) AS title,
  (e."categoryId" IS NOT NULL) AS has_category,
  (e."primarySubcategoryId" IS NOT NULL) AS has_subcategory,
  (coalesce(e."imageUrl", eo."imageUrl") IS NOT NULL) AS has_image,
  coalesce(c.title,'') AS city,
  coalesce(v.title,'') AS venue,
  GREATEST(length(coalesce(e.description,'')), length(coalesce(eo.description,'')), length(coalesce(eo."shortDescription",''))) AS desc_len
FROM d_links l
JOIN "Event" e ON e.id = l.event_id
LEFT JOIN "EventOverride" eo ON eo."eventId" = e.id
LEFT JOIN "City" c ON c.id = e."primaryCityId"
LEFT JOIN "Venue" v ON v.id = e."venueId";

CREATE TEMP TABLE d_sess AS
SELECT l.page_id,
  count(*) FILTER (WHERE s."isActive" IS NOT FALSE AND s."cancelledAt" IS NULL AND s."startsAt" IS NOT NULL
    AND s."startsAt" >= now() - interval '15 minutes') AS future,
  count(*) FILTER (WHERE s."isActive" IS NOT FALSE AND s."cancelledAt" IS NULL AND s."startsAt" IS NOT NULL
    AND s."startsAt" >= now() - interval '15 minutes'
    AND lower(coalesce(s."sourceStatus",'')) NOT IN ('widget_blocked','paused','suspended','stopped','cancelled','canceled','draft','hidden','stand_by','closed','sales_closed','sale_closed','not_for_sale')) AS future_sellable
FROM d_links l JOIN "EventSession" s ON s."eventId" = l.event_id
GROUP BY 1;

CREATE TEMP TABLE d_offers AS
SELECT l.page_id, count(*) AS offers
FROM d_links l JOIN "EventOffer" o ON o."eventId" = l.event_id AND o.active IS NOT FALSE
GROUP BY 1;

CREATE TEMP TABLE d_ident AS
SELECT DISTINCT l."eventPageId" AS page_id, s.code::text || ':' || sl."metaExternalId" AS key
FROM "EventPageEvent" l
JOIN "EventSourceLink" sl ON sl."eventId" = l."eventId"
JOIN "Source" s ON s.id = sl."sourceId"
WHERE coalesce(sl."metaExternalId",'') <> '';

CREATE TEMP TABLE d_dup AS
SELECT page_id, count(*) OVER (PARTITION BY key) AS dup_pages FROM d_ident;

CREATE TEMP TABLE d_dup_live AS
SELECT DISTINCT s.code::text || ':' || sl."metaExternalId" AS key
FROM "EventPageEvent" l
JOIN "EventPage" p ON p.id = l."eventPageId"
JOIN "EventSourceLink" sl ON sl."eventId" = l."eventId"
JOIN "Source" s ON s.id = sl."sourceId"
WHERE coalesce(sl."metaExternalId",'') <> ''
  AND p.status = 'READY' AND p."isIndexable" AND p."publishedAt" IS NOT NULL;

CREATE TEMP TABLE d_out AS
SELECT p.id, p.slug, coalesce(p.summary,'') AS summary, p.content::text AS content,
       coalesce(ev.events,'[]') AS events,
       coalesce(ss.future,0) AS future, coalesce(ss.future_sellable,0) AS future_sellable,
       coalesce(of.offers,0) AS offers,
       coalesce(dp.dup_pages,1) AS dup_pages,
       (dl.live_key IS NOT NULL) AS dup_indexable,
       coalesce(src.sources,'') AS sources
FROM d_pages p
LEFT JOIN (
  SELECT page_id, jsonb_agg(jsonb_build_object(
    'id', event_id, 'status', status, 'kind', kind, 'title', title,
    'hasCategory', has_category, 'hasSubcategory', has_subcategory, 'hasImage', has_image,
    'city', city, 'venue', venue, 'descriptionLength', desc_len) ORDER BY position) AS events
  FROM d_events GROUP BY page_id
) ev ON ev.page_id = p.id
LEFT JOIN d_sess ss ON ss.page_id = p.id
LEFT JOIN d_offers of ON of.page_id = p.id
LEFT JOIN d_dup dp ON dp.page_id = p.id
LEFT JOIN (SELECT DISTINCT i.page_id, true AS live_key FROM d_ident i JOIN d_dup_live l ON l.key = i.key) dl ON dl.page_id = p.id
LEFT JOIN (
  SELECT l.page_id, string_agg(DISTINCT s.code::text, '+') AS sources
  FROM d_links l JOIN "EventSourceLink" sl ON sl."eventId" = l.event_id JOIN "Source" s ON s.id = sl."sourceId"
  GROUP BY 1
) src ON src.page_id = p.id;
\copy (SELECT * FROM d_out ORDER BY id) TO STDOUT WITH CSV HEADER
