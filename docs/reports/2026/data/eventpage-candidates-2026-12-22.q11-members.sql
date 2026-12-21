\pset pager off
CREATE TEMP TABLE p_links AS
SELECT l."eventPageId" AS page_id, l."eventId" AS event_id, l."position"
FROM "EventPageEvent" l
JOIN "EventPage" p ON p.id = l."eventPageId" AND p.status = 'DRAFT';

CREATE TEMP TABLE ev_sess AS
SELECT s."eventId" AS event_id,
  count(*) FILTER (WHERE s."isActive" IS NOT FALSE AND s."cancelledAt" IS NULL AND s."startsAt" IS NOT NULL
    AND s."startsAt" >= now() - interval '15 minutes') AS future,
  count(*) FILTER (WHERE s."isActive" IS NOT FALSE AND s."cancelledAt" IS NULL AND s."startsAt" IS NOT NULL
    AND s."startsAt" >= now() - interval '15 minutes'
    AND lower(coalesce(s."sourceStatus",'')) NOT IN ('widget_blocked','paused','suspended','stopped','cancelled','canceled','draft','hidden','stand_by','closed','sales_closed','sale_closed','not_for_sale')) AS future_sellable
FROM "EventSession" s
WHERE s."eventId" IN (SELECT event_id FROM p_links)
GROUP BY 1;

CREATE TEMP TABLE ev_offers AS
SELECT o."eventId" AS event_id, count(*) AS offers
FROM "EventOffer" o
WHERE o.active IS NOT FALSE AND o."eventId" IN (SELECT event_id FROM p_links)
GROUP BY 1;

CREATE TEMP TABLE ev_meta AS
SELECT e.id AS event_id, e.status::text AS status, e.kind::text AS kind,
  btrim(coalesce(e.title,'')) AS title,
  (e."categoryId" IS NOT NULL) AS has_category,
  (e."primarySubcategoryId" IS NOT NULL) AS has_subcategory,
  (coalesce(e."imageUrl", eo."imageUrl") IS NOT NULL) AS has_image,
  coalesce(c.title,'') AS city,
  coalesce(v.title,'') AS venue,
  GREATEST(length(coalesce(e.description,'')), length(coalesce(eo.description,'')), length(coalesce(eo."shortDescription",''))) AS desc_len,
  coalesce(ss.future,0) AS future,
  coalesce(ss.future_sellable,0) AS future_sellable,
  coalesce(of.offers,0) AS offers
FROM "Event" e
LEFT JOIN "EventOverride" eo ON eo."eventId" = e.id
LEFT JOIN "City" c ON c.id = e."primaryCityId"
LEFT JOIN "Venue" v ON v.id = e."venueId"
LEFT JOIN ev_sess ss ON ss.event_id = e.id
LEFT JOIN ev_offers of ON of.event_id = e.id
WHERE e.id IN (SELECT event_id FROM p_links);

CREATE TEMP TABLE out_members AS
SELECT l.page_id,
       jsonb_agg(jsonb_build_object(
         'id', m.event_id, 'status', m.status, 'kind', m.kind, 'title', m.title,
         'hasCategory', m.has_category, 'hasSubcategory', m.has_subcategory, 'hasImage', m.has_image,
         'city', m.city, 'venue', m.venue, 'descriptionLength', m.desc_len,
         'future', m.future, 'futureSellable', m.future_sellable, 'offers', m.offers
       ) ORDER BY l.position) AS events
FROM p_links l JOIN ev_meta m ON m.event_id = l.event_id
GROUP BY 1;
\copy (SELECT * FROM out_members ORDER BY page_id) TO STDOUT WITH CSV HEADER
