-- PERF.P1.B: expression index for the TicketsCloud meta sibling lookup in
-- public-event.dto.ts:
--   WHERE sl."sourceId" IN (...) AND trim(sl."metaExternalId") IN (...)
-- PostgreSQL normalises trim(text) to btrim(text); the indexed expression uses
-- the same function and column collation as the query, so identity semantics,
-- NULL handling and whitespace trimming are unchanged.
--
-- Prisma runs migrations inside a transaction, so CREATE INDEX CONCURRENTLY
-- cannot be used in this file. On a busy database pre-create the index manually
-- with CREATE INDEX CONCURRENTLY (same name/expression) and then run db:deploy:
-- IF NOT EXISTS turns this migration into a recorded no-op.
CREATE INDEX IF NOT EXISTS "EventSourceLink_sourceId_trimMetaExternalId_idx"
  ON "EventSourceLink" ("sourceId", trim("metaExternalId"));

-- Collect expression statistics for the new index so the planner estimates
-- trim("metaExternalId") selectivity from data instead of the default guess
-- (measured: without this, a nested-loop random-read plan was chosen right
-- after the build; after ANALYZE the parallel plan is stable). ANALYZE is
-- allowed inside a transaction and takes ShareUpdateExclusiveLock.
ANALYZE "EventSourceLink";
