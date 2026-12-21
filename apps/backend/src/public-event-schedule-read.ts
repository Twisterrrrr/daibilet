// A bounded privileged-free PostgreSQL read; all scope and time values are bound parameters.
export const CERTIFIED_PUBLIC_EVENT_SCHEDULE_SQL = `
-- Shadow query only: no API wiring. PostgreSQL / Prisma EventSession startsAt is TIMESTAMP(3) by schema.
-- Parameters: eligible event ids (event sale status checked in JS), TC subset, blocked statuses,
-- same requested now as the exact builder, limit, offset. OPEN_DATE representative stays on oracle.
WITH bounded AS MATERIALIZED (
 SELECT id, "eventId", "startsAt", "endsAt",
        coalesce("sourceStatus",'') COLLATE "C" AS status
 FROM "EventSession"
 WHERE "eventId" = ANY(ARRAY(SELECT jsonb_array_elements_text($1::jsonb)))
   AND "isActive" = true AND "cancelledAt" IS NULL
   AND ("endsAt" >= ($4::timestamptz AT TIME ZONE 'UTC') OR "startsAt" >= ($4::timestamptz AT TIME ZONE 'UTC'))
 LIMIT 20001
), normalized AS (
 SELECT *,
   status !~ '^[A-Za-z0-9_]*$' AS unknown_encoding,
   lower(status) AS normalized_status
 FROM bounded
), eligible_candidate AS MATERIALIZED (
 SELECT *
 FROM normalized
 WHERE NOT (NOT unknown_encoding AND normalized_status = ANY(ARRAY(SELECT jsonb_array_elements_text($3::jsonb))))
   AND NOT (NOT unknown_encoding AND "eventId" = ANY(ARRAY(SELECT jsonb_array_elements_text($2::jsonb)))
            AND normalized_status NOT IN ('widget', 'open_date')
            AND "startsAt" IS NOT NULL
            AND "startsAt" < date_trunc('second', ($4::timestamptz AT TIME ZONE 'UTC')))
), cert AS (
 SELECT CASE
   WHEN (SELECT count(*) FROM bounded) > 20000 THEN 'budget'
   WHEN count(*)=0 THEN 'no_physical_slots'
   WHEN bool_or(unknown_encoding OR normalized_status IN ('widget','open_date')
                 OR "startsAt" IS NULL OR "startsAt" < ($4::timestamptz AT TIME ZONE 'UTC') + interval '1 minute'
                 OR "endsAt" - "startsAt" >= interval '36 hours') THEN 'noncanonical_schedule'
   WHEN count(*) <> count(DISTINCT "startsAt") THEN 'timestamp_overlap'
   ELSE 'ok'
 END AS state, count(*)::int AS total
 FROM eligible_candidate
)
SELECT state,
       CASE WHEN state = 'ok' THEN total END AS total,
       ARRAY (SELECT id FROM eligible_candidate
              WHERE cert.state = 'ok'
              ORDER BY "startsAt" ASC
              LIMIT $5::int OFFSET $6::bigint) AS ids
FROM cert;
`;
