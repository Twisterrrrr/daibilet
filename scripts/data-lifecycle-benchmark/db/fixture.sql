\set ON_ERROR_STOP on
DROP TABLE IF EXISTS public._dl_bench_source_counts;
CREATE TABLE public._dl_bench_source_counts (
  event_ordinal integer PRIMARY KEY,
  session_count integer NOT NULL CHECK (session_count >= 0)
);
\copy public._dl_bench_source_counts(event_ordinal, session_count) FROM '/tmp/dl-bench/events.tsv' WITH (FORMAT csv, DELIMITER E'\t')

INSERT INTO "City" (id, slug, title, "isDestination")
SELECT 'bench_city_' || lpad(n::text, 4, '0'),
       CASE WHEN n = 1 THEN 'novosibirsk' ELSE 'bench-city-' || lpad(n::text, 4, '0') END,
       CASE WHEN n = 1 THEN 'Новосибирск' ELSE 'Benchmark City ' || lpad(n::text, 4, '0') END,
       true
FROM generate_series(1, 226) AS n;

INSERT INTO "Venue" (id, slug, title, "cityId", kind, "pageStatus", "createdAt", "updatedAt")
SELECT 'bench_venue_' || lpad(n::text, 5, '0'),
       CASE WHEN n = 1 THEN 'benchmark-venue' ELSE 'benchmark-venue-' || lpad(n::text, 5, '0') END,
       CASE WHEN n = 1 THEN 'Клуб Алексея Козлова' ELSE 'Benchmark Venue ' || lpad(n::text, 5, '0') END,
       'bench_city_' || lpad((((n - 1) % 226) + 1)::text, 4, '0'),
       CASE WHEN n = 1 THEN 'CLUB_BAR_RESTAURANT'::"VenueKind" ELSE 'OTHER'::"VenueKind" END,
       CASE WHEN n = 1 THEN 'PUBLISHED'::"VenuePageStatus" ELSE 'NONE'::"VenuePageStatus" END,
       timestamptz '2026-12-01 00:00:00+00', timestamptz '2026-12-01 00:00:00+00'
FROM generate_series(1, 1419) AS n;

INSERT INTO "Event" (id, slug, title, kind, status, "purchaseFlow", "managementMode", "primaryCityId", "venueId", "priceFromRub", "ticketsVacant", "imageUrl", "createdAt", "updatedAt")
SELECT s.id, 'benchmark-event-' || lpad(s.event_ordinal::text, 6, '0'),
       'Benchmark Event ' || lpad(s.event_ordinal::text, 6, '0'),
       'SINGLE'::"EventKind", 'PUBLISHED'::"PublishStatus", 'EXTERNAL'::"PurchaseFlow", 'SOURCE_MANAGED'::"EventManagementMode",
       'bench_city_' || lpad((((s.event_ordinal - 1) % 226) + 1)::text, 4, '0'),
       'bench_venue_' || lpad((((s.event_ordinal - 1) % 1419) + 1)::text, 5, '0'),
       1500 + (s.event_ordinal % 5000), 20,
       'https://benchmark.invalid/images/event-' || lpad(s.event_ordinal::text, 6, '0') || '.jpg',
       timestamptz '2026-12-01 00:00:00+00', timestamptz '2026-12-01 00:00:00+00'
FROM (SELECT event_ordinal,
             'bench_event_' || lpad(event_ordinal::text, 6, '0') AS id
      FROM public._dl_bench_source_counts) AS s;

INSERT INTO "EventSession" (id, "eventId", "startsAt", "sourceStatus", "priceFromRub", "ticketsVacant", "isActive")
SELECT 'bench_slot_' || lpad(s.event_ordinal::text, 6, '0') || '_' || lpad(slot.n::text, 5, '0'),
       s.id,
       timestamptz '2026-12-15 12:00:00+00' + (((s.event_ordinal + slot.n) % 180)::text || ' days')::interval,
       'ACTIVE', 1500 + (s.event_ordinal % 5000), 20, true
FROM (SELECT row_number() OVER (ORDER BY event_ordinal)::integer AS event_ordinal,
             'bench_event_' || lpad(event_ordinal::text, 6, '0') AS id,
             session_count
      FROM public._dl_bench_source_counts) AS s
CROSS JOIN LATERAL generate_series(1, s.session_count) AS slot(n);

INSERT INTO "EventOffer" (id, "eventId", "sourceCode", title, "priceRub", active, "widgetUrl", "deeplinkUrl")
SELECT 'bench_offer_' || lpad(event_ordinal::text, 6, '0'),
       'bench_event_' || lpad(event_ordinal::text, 6, '0'),
       'MANUAL'::"SourceCode", 'Benchmark offer', 1500 + (event_ordinal % 5000), true,
       'https://benchmark.invalid/widget', 'https://benchmark.invalid/event/' || lpad(event_ordinal::text, 6, '0')
FROM public._dl_bench_source_counts;

INSERT INTO "EventPage" (id, slug, title, summary, content, status, "isIndexable", "publishedAt", "createdAt", "updatedAt")
SELECT 'bench_event_page_' || n, 'profile-event-page-' || (n - 1),
       'Benchmark EventPage ' || n, 'Synthetic benchmark page', '{}'::jsonb, 'PUBLISHED', true,
       timestamptz '2026-12-01 00:00:00+00', timestamptz '2026-12-01 00:00:00+00', timestamptz '2026-12-01 00:00:00+00'
FROM generate_series(1, 3) AS n;

INSERT INTO "EventPageEvent" (id, "eventPageId", "eventId", position, role)
SELECT 'bench_page_event_' || n, 'bench_event_page_' || n,
       'bench_event_' || lpad(n::text, 6, '0'), 0, 'PRIMARY'
FROM generate_series(1, 3) AS n;

DROP TABLE public._dl_bench_source_counts;
