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
-- the pre-check below verifies the existing index and skips creation.
-- Lock wait is bounded so deploy fails fast instead of queueing behind a long
-- transaction holding a conflicting lock on "EventSourceLink".
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  idx record;
  existing_oid oid;
  expected_table oid := 'public."EventSourceLink"'::regclass;
  expected_opclass oid;
  expected_coll_source oid;
  expected_coll_meta oid;
  idx_schema text := 'public';
  idx_name text := 'EventSourceLink_sourceId_trimMetaExternalId_idx';
BEGIN
  SELECT opc.oid INTO expected_opclass
  FROM pg_opclass opc
  JOIN pg_am am ON am.oid = opc.opcmethod
  JOIN pg_namespace n ON n.oid = opc.opcnamespace
  WHERE am.amname = 'btree' AND opc.opcname = 'text_ops' AND n.nspname = 'pg_catalog';
  IF expected_opclass IS NULL THEN
    RAISE EXCEPTION 'pg_catalog.text_ops operator class not found';
  END IF;

  SELECT attcollation INTO expected_coll_source
  FROM pg_attribute
  WHERE attrelid = expected_table AND attname = 'sourceId' AND NOT attisdropped;
  SELECT attcollation INTO expected_coll_meta
  FROM pg_attribute
  WHERE attrelid = expected_table AND attname = 'metaExternalId' AND NOT attisdropped;
  IF expected_coll_source IS NULL OR expected_coll_meta IS NULL THEN
    RAISE EXCEPTION 'Expected columns "sourceId"/"metaExternalId" not found on %.', expected_table;
  END IF;

  SELECT c.oid INTO existing_oid
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = idx_schema AND c.relname = idx_name;

  IF existing_oid IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = existing_oid AND c.relkind = 'i') THEN
      RAISE EXCEPTION 'Relation %.% exists but is not an index', idx_schema, idx_name;
    END IF;

    SELECT i.indrelid, am.amname, i.indisunique, i.indpred IS NULL AS no_predicate,
           i.indisvalid, i.indisready, i.indislive,
           i.indnkeyatts, i.indnatts, i.indoption::text AS options,
           i.indclass[0] AS opclass_1, i.indclass[1] AS opclass_2,
           i.indcollation[0] AS collation_1, i.indcollation[1] AS collation_2,
           ARRAY(SELECT pg_get_indexdef(i.indexrelid, k, false) FROM generate_series(1, i.indnkeyatts) AS k) AS keys
      INTO idx
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_am am ON am.oid = c.relam
    WHERE i.indexrelid = existing_oid;

    IF NOT FOUND
       OR idx.indrelid <> expected_table
       OR idx.amname <> 'btree'
       OR idx.indisunique
       OR NOT idx.no_predicate
       OR idx.indnkeyatts <> 2
       OR idx.indnatts <> 2
       OR idx.options <> '0 0'
       OR idx.keys <> ARRAY['"sourceId"', 'TRIM(BOTH FROM "metaExternalId")']
       OR idx.opclass_1 <> expected_opclass
       OR idx.opclass_2 <> expected_opclass
       OR idx.collation_1 <> expected_coll_source
       OR idx.collation_2 <> expected_coll_meta
       OR NOT (idx.indisvalid AND idx.indisready AND idx.indislive)
    THEN
      RAISE EXCEPTION 'Existing index %.% has unexpected definition or is invalid: table=%, method=%, unique=%, predicate_free=%, keys=%, options=%, opclass=[%,%], collation=[%,%] (expected opclass [%,%], collation [%,%]), valid=%, ready=%, live=%',
        idx_schema, idx_name, idx.indrelid::regclass, idx.amname, idx.indisunique, idx.no_predicate,
        idx.keys, idx.options, idx.opclass_1, idx.opclass_2, idx.collation_1, idx.collation_2,
        expected_opclass, expected_opclass, expected_coll_source, expected_coll_meta,
        idx.indisvalid, idx.indisready, idx.indislive;
    END IF;
    RAISE NOTICE 'Index %.% already exists with expected definition; skipping creation', idx_schema, idx_name;
  ELSE
    EXECUTE format('CREATE INDEX %I ON public.%I ("sourceId", trim("metaExternalId"))', idx_name, 'EventSourceLink');

    SELECT i.indrelid, am.amname, i.indisunique, i.indpred IS NULL AS no_predicate,
           i.indisvalid, i.indisready, i.indislive,
           i.indnkeyatts, i.indnatts, i.indoption::text AS options,
           i.indclass[0] AS opclass_1, i.indclass[1] AS opclass_2,
           i.indcollation[0] AS collation_1, i.indcollation[1] AS collation_2,
           ARRAY(SELECT pg_get_indexdef(i.indexrelid, k, false) FROM generate_series(1, i.indnkeyatts) AS k) AS keys
      INTO idx
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_am am ON am.oid = c.relam
    WHERE i.indexrelid = to_regclass('public."EventSourceLink_sourceId_trimMetaExternalId_idx"');

    IF NOT FOUND
       OR idx.indrelid <> expected_table
       OR idx.amname <> 'btree'
       OR idx.indisunique
       OR NOT idx.no_predicate
       OR idx.indnkeyatts <> 2
       OR idx.indnatts <> 2
       OR idx.options <> '0 0'
       OR idx.keys <> ARRAY['"sourceId"', 'TRIM(BOTH FROM "metaExternalId")']
       OR idx.opclass_1 <> expected_opclass
       OR idx.opclass_2 <> expected_opclass
       OR idx.collation_1 <> expected_coll_source
       OR idx.collation_2 <> expected_coll_meta
       OR NOT (idx.indisvalid AND idx.indisready AND idx.indislive)
    THEN
      RAISE EXCEPTION 'Created index %.% failed verification: table=%, method=%, unique=%, predicate_free=%, keys=%, options=%, opclass=[%,%], collation=[%,%] (expected opclass [%,%], collation [%,%]), valid=%, ready=%, live=%',
        idx_schema, idx_name, idx.indrelid::regclass, idx.amname, idx.indisunique, idx.no_predicate,
        idx.keys, idx.options, idx.opclass_1, idx.opclass_2, idx.collation_1, idx.collation_2,
        expected_opclass, expected_opclass, expected_coll_source, expected_coll_meta,
        idx.indisvalid, idx.indisready, idx.indislive;
    END IF;
  END IF;
END $$;

-- Collect expression statistics for the new index so the planner estimates
-- trim("metaExternalId") selectivity from data instead of the default guess
-- (measured: without this, a nested-loop random-read plan was chosen right
-- after the build; after ANALYZE the parallel plan is stable). ANALYZE is
-- allowed inside a transaction and takes ShareUpdateExclusiveLock.
ANALYZE "EventSourceLink";
