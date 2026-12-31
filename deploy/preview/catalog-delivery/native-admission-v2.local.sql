-- LOCAL SYNTHETIC CONTRACT ONLY. Install after archived R2 and cityfirst-admission.local.sql.
-- Deliberately no real role grants, migration, publisher credential or production install.
BEGIN;
CREATE TABLE catalog_pointer.media_authority_v2 (
  one boolean PRIMARY KEY CHECK(one), generation text NOT NULL CHECK(generation ~ '^[0-9a-f]{64}$'),
  active boolean NOT NULL, valid_until timestamptz NOT NULL
);
CREATE TABLE catalog_pointer.delivery_approval_v2 (
  body_sha256 text PRIMARY KEY CHECK(body_sha256 ~ '^[0-9a-f]{64}$'),
  media_generation text NOT NULL CHECK(media_generation ~ '^[0-9a-f]{64}$'),
  media_authority_sha256 text NOT NULL CHECK(media_authority_sha256 ~ '^[0-9a-f]{64}$'),
  commercial_sha256 text NOT NULL CHECK(commercial_sha256 ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL, revoked_at timestamptz
);
REVOKE ALL ON TABLE catalog_pointer.media_authority_v2,catalog_pointer.delivery_approval_v2 FROM PUBLIC;
-- Owner-only local function. Returns digest for independent review, never writes an approval.
-- Locks Event parents and Session/Offer targets before links: corresponding FK insertions
-- cannot change this scope during commit. Any conflicting transaction aborts or waits.
CREATE FUNCTION catalog_pointer.commercial_witness_v2(payload text) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE snapshot jsonb := payload::jsonb; event_ids text[]; n integer; witness jsonb;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' OR
     jsonb_typeof(snapshot->'sessions') IS DISTINCT FROM 'array' OR
     jsonb_typeof(snapshot->'commercialOffers') IS DISTINCT FROM 'array' OR
     NOT (snapshot ? 'placesV1') THEN RAISE EXCEPTION 'COMMERCIAL_SCOPE_HOLD'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(snapshot->'sessions') r
       WHERE jsonb_typeof(r) <> 'object' OR coalesce(nullif(r->>'id',''),'')='' OR
         (r ? 'groupEventIds' AND (jsonb_typeof(r->'groupEventIds') <> 'array' OR NOT (r->'groupEventIds' ? (r->>'id')))) OR
         (r ? 'upcomingSlots' AND jsonb_typeof(r->'upcomingSlots') <> 'array'))
     THEN RAISE EXCEPTION 'COMMERCIAL_SCOPE_HOLD'; END IF;
  SELECT array_agg(DISTINCT m.id ORDER BY m.id) INTO event_ids
  FROM jsonb_array_elements(snapshot->'sessions') r
  CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(r->'groupEventIds',jsonb_build_array(r->>'id'))) m(id);
  IF coalesce(cardinality(event_ids),0)=0 OR array_position(event_ids,NULL) IS NOT NULL OR
     jsonb_array_length(snapshot->'commercialOffers') <> cardinality(event_ids) OR
     (SELECT count(DISTINCT entry->>'eventId') FROM jsonb_array_elements(snapshot->'commercialOffers') entry) <> cardinality(event_ids)
     THEN RAISE EXCEPTION 'COMMERCIAL_SCOPE_HOLD'; END IF;
  -- No event can participate in multiple groups; duplicate member or representative is rejected.
  IF (SELECT count(*) FROM jsonb_array_elements(snapshot->'sessions') r
     CROSS JOIN LATERAL jsonb_array_elements_text(coalesce(r->'groupEventIds',jsonb_build_array(r->>'id'))) m(id)) <> cardinality(event_ids)
     THEN RAISE EXCEPTION 'COMMERCIAL_SCOPE_HOLD'; END IF;
  PERFORM e.id FROM public."Event" e WHERE e.id=ANY(event_ids) ORDER BY e.id COLLATE "C" FOR UPDATE;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n<>cardinality(event_ids) THEN RAISE EXCEPTION 'COMMERCIAL_SCOPE_HOLD'; END IF;
  PERFORM o.id FROM public."EventOffer" o WHERE o."eventId"=ANY(event_ids) ORDER BY o.id COLLATE "C" FOR UPDATE;
  PERFORM s.id FROM public."EventSession" s WHERE s."eventId"=ANY(event_ids) ORDER BY s.id COLLATE "C" FOR UPDATE;
  PERFORM l.id FROM public."ProviderLink" l WHERE l."eventId"=ANY(event_ids) OR
    l."sessionId" IN (SELECT id FROM public."EventSession" WHERE "eventId"=ANY(event_ids)) OR
    l."offerId" IN (SELECT id FROM public."EventOffer" WHERE "eventId"=ANY(event_ids)) ORDER BY l.id COLLATE "C" FOR UPDATE;
  PERFORM l.id FROM public."EventSourceLink" l WHERE l."eventId"=ANY(event_ids) ORDER BY l.id COLLATE "C" FOR UPDATE;
  PERFORM src.id FROM public."Source" src WHERE src.id IN (
    SELECT l."sourceId" FROM public."EventSourceLink" l WHERE l."eventId"=ANY(event_ids)
    UNION SELECT l."sourceId" FROM public."ProviderLink" l WHERE l."eventId"=ANY(event_ids) OR
      l."sessionId" IN (SELECT id FROM public."EventSession" WHERE "eventId"=ANY(event_ids)) OR
      l."offerId" IN (SELECT id FROM public."EventOffer" WHERE "eventId"=ANY(event_ids))) ORDER BY src.id COLLATE "C" FOR SHARE;
  -- Selected offer identities must match the exact existing V1 contract.
  IF EXISTS (WITH chosen AS (
    SELECT DISTINCT ON(o."eventId") o.* FROM public."EventOffer" o WHERE o.active AND o."eventId"=ANY(event_ids)
    ORDER BY o."eventId",(o."priceRub">=100) DESC NULLS LAST,o."priceRub" ASC NULLS LAST,o.id COLLATE "C")
    SELECT 1 FROM jsonb_array_elements(snapshot->'commercialOffers') entry LEFT JOIN chosen o ON o."eventId"=entry->>'eventId'
    WHERE NOT coalesce(entry->>'eventId'=ANY(event_ids),false) OR NOT (entry ? 'offerId' AND entry ? 'sha256') OR
     entry->>'offerId' IS DISTINCT FROM o.id OR entry->>'sha256' IS DISTINCT FROM CASE WHEN o.id IS NOT NULL THEN
       encode(sha256(convert_to('['||concat_ws(',',coalesce(to_json(o."eventId")::text,'null'),coalesce(to_json(o.id)::text,'null'),
       coalesce(to_json(o."sourceCode"::text)::text,'null'),coalesce(to_json(o.title)::text,'null'),coalesce(to_json(o."priceRub")::text,'null'),
       coalesce(to_json(o."oldPriceRub")::text,'null'),coalesce(to_json(CASE WHEN o."sourceCode"::text='TICKETSCLOUD' AND o."widgetUrl" LIKE 'https://ticketscloud.org/v1/widgets/common?%' THEN regexp_replace(o."widgetUrl",'^https://ticketscloud\.org/','https://ticketscloud.com/') ELSE o."widgetUrl" END)::text,'null'),coalesce(to_json(CASE WHEN o."sourceCode"::text='TICKETSCLOUD' AND o."deeplinkUrl" LIKE 'https://ticketscloud.org/v1/widgets/common?%' THEN regexp_replace(o."deeplinkUrl",'^https://ticketscloud\.org/','https://ticketscloud.com/') ELSE o."deeplinkUrl" END)::text,'null'))||']','UTF8')),'hex') END)
    THEN RAISE EXCEPTION 'COMMERCIAL_IDENTITY_HOLD'; END IF;
  -- Any actionable physical slot must exist in its own group and remain on sale.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(snapshot->'sessions') r
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(r->'upcomingSlots','[]')) slot
    LEFT JOIN public."EventSession" s ON s.id=slot->>'id' AND s."eventId"=slot->>'eventId'
    LEFT JOIN public."Event" e ON e.id=s."eventId"
    WHERE nullif(slot->>'purchaseUrl','') IS NOT NULL AND
      (s.id IS NULL OR NOT s."isActive" OR s."cancelledAt" IS NOT NULL OR s."archivedAt" IS NOT NULL OR
       (CASE WHEN slot->>'startsAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z$'
             THEN (s."startsAt" AT TIME ZONE 'UTC') IS DISTINCT FROM (slot->>'startsAt')::timestamptz
             ELSE true END) OR
       e.status::text IN ('HIDDEN','DRAFT') OR lower(coalesce(s."sourceStatus",'')) IN ('widget_blocked','paused','suspended','stopped','cancelled','canceled','draft','hidden','stand_by','closed','sales_closed','sale_closed','not_for_sale') OR
       lower(coalesce(e."sourceStatus",'')) IN ('widget_blocked','paused','suspended','stopped','cancelled','canceled','draft','hidden','stand_by','closed','sales_closed','sale_closed','not_for_sale') OR
       NOT (coalesce(r->'groupEventIds',jsonb_build_array(r->>'id')) ? (s."eventId"))))
    THEN RAISE EXCEPTION 'COMMERCIAL_SLOT_HOLD'; END IF;
  -- Native URL admission is deliberately a strict subset. Unknown host/format,
  -- ambiguous repeated target parameter or missing exact current slot identity is HOLD.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(snapshot->'sessions') r
    CROSS JOIN LATERAL jsonb_array_elements(coalesce(r->'upcomingSlots','[]')) slot
    JOIN public."EventSession" s ON s.id=slot->>'id' AND s."eventId"=slot->>'eventId'
    LEFT JOIN LATERAL (SELECT l."externalId",l."externalParentId",src.code::text provider FROM public."ProviderLink" l JOIN public."Source" src ON src.id=l."sourceId"
      WHERE l."sessionId"=s.id AND l."entityKind"='SESSION' ORDER BY l."updatedAt" DESC,l.id COLLATE "C" DESC LIMIT 1) link ON true
    LEFT JOIN LATERAL (SELECT o."sourceCode"::text provider,o."widgetUrl",o."deeplinkUrl" FROM public."EventOffer" o
      WHERE o."eventId"=s."eventId" AND o.active AND (link.provider IS NULL OR o."sourceCode"::text=link.provider)
      ORDER BY (o."priceRub">=100) DESC NULLS LAST,o."priceRub" ASC NULLS LAST,o.id COLLATE "C" LIMIT 1) offer ON true
    CROSS JOIN LATERAL (SELECT slot->>'purchaseUrl' url,coalesce(link.provider,offer.provider) provider) p
    WHERE nullif(p.url,'') IS NOT NULL AND NOT coalesce(CASE p.provider
      WHEN 'TICKETSCLOUD' THEN length(p.url)<=4096 AND p.url ~ '^https://ticketscloud\.com/v1/widgets/common\?[^#[:space:]]+$' AND
        coalesce(link."externalId",s."externalId") ~ '^[A-Za-z0-9_-]+$' AND
        (SELECT count(*) FROM regexp_matches(p.url,'[?&]event=','g'))=1 AND
        (regexp_match(p.url,'[?&]event=([A-Za-z0-9_-]+)(&|$)'))[1]=coalesce(link."externalId",s."externalId")
      WHEN 'TEPLOHOD' THEN length(p.url)<=4096 AND p.url ~ '^https://account\.teplohod\.info/order/event-order\?[^#[:space:]]+$' AND
        link."externalParentId" ~ '^[0-9]+$' AND
        (SELECT count(*) FROM regexp_matches(p.url,'[?&]event_id=','g'))=1 AND
        (regexp_match(p.url,'[?&]event_id=([0-9]+)(&|$)'))[1]=link."externalParentId"
      WHEN 'MANUAL' THEN p.url=offer."widgetUrl" OR p.url=offer."deeplinkUrl"
      ELSE false END,false)) THEN RAISE EXCEPTION 'COMMERCIAL_SLOT_URL_HOLD'; END IF;
  -- Hash all current commercial inputs in deterministic order; conservative on any changed row.
  -- Row payloads are hashed in DB, not disclosed to the publisher/transport.
  SELECT jsonb_build_object(
    'event',(SELECT coalesce(jsonb_agg(jsonb_build_array(e.id,e.status,e."sourceStatus",e."ticketsVacant",e."priceFromRub") ORDER BY e.id COLLATE "C"),'[]') FROM public."Event" e WHERE e.id=ANY(event_ids)),
    'offer',(SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.id COLLATE "C"),'[]') FROM public."EventOffer" o WHERE o."eventId"=ANY(event_ids)),
    'session',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id COLLATE "C"),'[]') FROM public."EventSession" s WHERE s."eventId"=ANY(event_ids)),
    'provider',(SELECT coalesce(jsonb_agg(jsonb_build_array(l.id,l."entityKind",l."sourceId",src.code,l."eventId",l."sessionId",l."offerId",l."externalId",l."externalParentId",l."sourceUrl",l.payload,l."updatedAt") ORDER BY l.id COLLATE "C"),'[]') FROM public."ProviderLink" l JOIN public."Source" src ON src.id=l."sourceId" WHERE l."eventId"=ANY(event_ids) OR l."sessionId" IN (SELECT id FROM public."EventSession" WHERE "eventId"=ANY(event_ids)) OR l."offerId" IN (SELECT id FROM public."EventOffer" WHERE "eventId"=ANY(event_ids))),
    'eventSource',(SELECT coalesce(jsonb_agg(jsonb_build_array(l.id,l."sourceId",src.code,l."eventId",l."externalId",l."metaExternalId",l."sourceUrl") ORDER BY l.id COLLATE "C"),'[]') FROM public."EventSourceLink" l JOIN public."Source" src ON src.id=l."sourceId" WHERE l."eventId"=ANY(event_ids))) INTO witness;
  RETURN encode(sha256(convert_to(witness::text,'UTF8')),'hex');
END $fn$;
REVOKE ALL ON FUNCTION catalog_pointer.commercial_witness_v2(text) FROM PUBLIC;
CREATE FUNCTION catalog_pointer.assert_delivery_v2(payload text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE approval catalog_pointer.delivery_approval_v2%ROWTYPE; authority catalog_pointer.media_authority_v2%ROWTYPE; current_witness text; snapshot jsonb:=payload::jsonb;
BEGIN
  IF snapshot->>'qaLeasePolicy' IS NOT NULL THEN
    IF snapshot->>'qaLeasePolicy'<>'SPB_MSK_ISOLATED_900_V1' OR current_database()<>'daibilet_tc_native_stage_20261231b' OR
       coalesce((snapshot->>'expiresAt')::bigint-(snapshot->>'builtAt')::bigint,0)<>900000 THEN RAISE EXCEPTION 'ISOLATED_QA_LEASE_HOLD'; END IF;
  ELSIF coalesce((snapshot->>'expiresAt')::bigint-(snapshot->>'builtAt')::bigint,300001)>300000 THEN RAISE EXCEPTION 'ORDINARY_LEASE_MAX'; END IF;
  SELECT * INTO approval FROM catalog_pointer.delivery_approval_v2 a WHERE a.body_sha256=encode(sha256(convert_to(payload,'UTF8')),'hex') FOR SHARE;
  IF NOT FOUND OR approval.revoked_at IS NOT NULL OR clock_timestamp()>=approval.expires_at THEN RAISE EXCEPTION 'INDEPENDENT_BODY_APPROVAL_HOLD'; END IF;
  SELECT * INTO authority FROM catalog_pointer.media_authority_v2 a WHERE a.one FOR SHARE;
  IF NOT FOUND OR NOT authority.active OR clock_timestamp()>=authority.valid_until OR authority.generation<>approval.media_generation OR
     jsonb_typeof(snapshot->'localMediaAuthorityV2') IS DISTINCT FROM 'object' OR
     snapshot->'localMediaAuthorityV2'->>'generation' IS DISTINCT FROM authority.generation OR
     snapshot->'localMediaAuthorityV2'->>'authoritySha256' IS DISTINCT FROM approval.media_authority_sha256 THEN RAISE EXCEPTION 'CURRENT_MEDIA_AUTHORITY_HOLD'; END IF;
  current_witness:=catalog_pointer.commercial_witness_v2(payload);
  IF current_witness IS DISTINCT FROM approval.commercial_sha256 THEN RAISE EXCEPTION 'COMMERCIAL_WITNESS_HOLD'; END IF;
  -- Recheck time after expensive lock acquisition; owner rows remain locked through commit.
  IF clock_timestamp()>=approval.expires_at OR clock_timestamp()>=authority.valid_until THEN RAISE EXCEPTION 'CURRENT_AUTHORITY_LEASE_HOLD'; END IF;
END $fn$;
REVOKE ALL ON FUNCTION catalog_pointer.assert_delivery_v2(text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION catalog_pointer.assert_review_admission(payload text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE
    snapshot jsonb := payload::jsonb;
    event_ids text[];
    locked_count integer;
BEGIN
    IF snapshot->>'localAdmissionV1' = 'current-offers-and-media-v2' THEN
      PERFORM catalog_pointer.assert_delivery_v2(payload); RETURN;
    ELSIF snapshot ? 'localAdmissionV1' AND snapshot->>'localAdmissionV1' IS DISTINCT FROM 'current-offers-without-media' THEN
      RAISE EXCEPTION 'UNKNOWN_ADMISSION_VERSION_HOLD';
    END IF;
    IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'CATALOG_ADMISSION_ISOLATION_HOLD';
    END IF;
    IF jsonb_typeof(snapshot->'commercialOffers') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'COMMERCIAL_AUTHORITY_HOLD';
    END IF;
    SELECT array_agg(DISTINCT members.id) INTO event_ids
    FROM jsonb_array_elements(snapshot->'sessions') AS item
    CROSS JOIN LATERAL jsonb_array_elements_text(
        coalesce(item->'groupEventIds',jsonb_build_array(item->>'id'))
    ) AS members(id);
    IF coalesce(cardinality(event_ids),0) = 0
       OR jsonb_array_length(snapshot->'commercialOffers') <> cardinality(event_ids)
       OR (SELECT count(DISTINCT entry->>'eventId')
           FROM jsonb_array_elements(snapshot->'commercialOffers') entry) <> cardinality(event_ids) THEN
        RAISE EXCEPTION 'COMMERCIAL_AUTHORITY_HOLD';
    END IF;

    -- Rights are not issued by the catalog database. Historical receipts do
    -- not authorize a restored image. Managed cuts are display-only for Media.
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(snapshot->'sessions') item
              WHERE nullif(item->>'imageUrl','') IS NOT NULL)
       OR EXISTS(SELECT 1 FROM jsonb_each(coalesce(snapshot->'placesV1'->'cities','{}')) city
                 CROSS JOIN LATERAL jsonb_array_elements(city.value->'cards') card
                 WHERE nullif(card->'row'->>'heroImageUrl','') IS NOT NULL) THEN
        RAISE EXCEPTION 'CURRENT_MEDIA_AUTHORITY_HOLD';
    END IF;

    -- Protect only these Event/Offer rows until the existing pointer commit.
    -- The parent lock conflicts with FK checks on new offers. Child locks
    -- cover price, URL, cancellation, reactivation and deletion.
    PERFORM e.id FROM public."Event" e WHERE e.id = ANY(event_ids)
      ORDER BY e.id COLLATE "C" FOR UPDATE;
    GET DIAGNOSTICS locked_count = ROW_COUNT;
    IF locked_count <> cardinality(event_ids) THEN
        RAISE EXCEPTION 'COMMERCIAL_AUTHORITY_HOLD';
    END IF;
    PERFORM o.id FROM public."EventOffer" o WHERE o."eventId" = ANY(event_ids)
      ORDER BY o.id COLLATE "C" FOR SHARE;
    IF EXISTS(
        WITH chosen AS (
            SELECT DISTINCT ON (o."eventId") o.*
            FROM public."EventOffer" o WHERE o.active AND o."eventId" = ANY(event_ids)
            ORDER BY o."eventId", (o."priceRub">=100) DESC NULLS LAST,
              o."priceRub" ASC NULLS LAST, o.id COLLATE "C"
        )
        SELECT 1 FROM jsonb_array_elements(snapshot->'commercialOffers') entry
        LEFT JOIN chosen o ON o."eventId"=entry->>'eventId'
        WHERE NOT coalesce(entry->>'eventId'=ANY(event_ids),false)
           OR NOT (entry ? 'offerId' AND entry ? 'sha256')
           OR entry->>'offerId' IS DISTINCT FROM o.id
           OR entry->>'sha256' IS DISTINCT FROM CASE WHEN o.id IS NOT NULL THEN
                encode(sha256(convert_to('['||concat_ws(',',
                    coalesce(to_json(o."eventId")::text,'null'), coalesce(to_json(o.id)::text,'null'),
                    coalesce(to_json(o."sourceCode"::text)::text,'null'),coalesce(to_json(o.title)::text,'null'),
                    coalesce(to_json(o."priceRub")::text,'null'),coalesce(to_json(o."oldPriceRub")::text,'null'),
                    coalesce(to_json(CASE WHEN o."sourceCode"::text='TICKETSCLOUD' AND o."widgetUrl" LIKE 'https://ticketscloud.org/v1/widgets/common?%' THEN regexp_replace(o."widgetUrl",'^https://ticketscloud\.org/','https://ticketscloud.com/') ELSE o."widgetUrl" END)::text,'null'),coalesce(to_json(CASE WHEN o."sourceCode"::text='TICKETSCLOUD' AND o."deeplinkUrl" LIKE 'https://ticketscloud.org/v1/widgets/common?%' THEN regexp_replace(o."deeplinkUrl",'^https://ticketscloud\.org/','https://ticketscloud.com/') ELSE o."deeplinkUrl" END)::text,'null')
                )||']','UTF8')),'hex') END
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_IDENTITY_HOLD';
    END IF;
    IF EXISTS(
        WITH chosen AS (
            SELECT DISTINCT ON (o."eventId") o.*
            FROM public."EventOffer" o WHERE o.active AND o."eventId" = ANY(event_ids)
            ORDER BY o."eventId", (o."priceRub">=100) DESC NULLS LAST,
              o."priceRub" ASC NULLS LAST, o.id COLLATE "C"
        )
        SELECT 1 FROM jsonb_array_elements(snapshot->'sessions') item
        LEFT JOIN chosen o ON o."eventId"=item->>'id'
        WHERE EXISTS(
            SELECT 1 FROM jsonb_each(item) f
            WHERE f.key IN ('purchaseUrl','widgetUrl','deeplinkUrl','widgetPayload','widgetProvider')
              AND f.value NOT IN ('null'::jsonb,'""'::jsonb)
              AND (o.id IS NULL OR o."sourceCode"::text <> 'MANUAL' OR
                   f.value IS DISTINCT FROM to_jsonb(o."widgetUrl") AND
                   f.value IS DISTINCT FROM to_jsonb(o."deeplinkUrl"))
        ) OR EXISTS(
            SELECT 1 FROM jsonb_array_elements(coalesce(item->'upcomingSlots','[]')) slot
            WHERE nullif(slot->>'purchaseUrl','') IS NOT NULL
        )
    ) THEN
        RAISE EXCEPTION 'COMMERCIAL_ACTION_HOLD';
    END IF;
END $fn$;
REVOKE ALL ON FUNCTION catalog_pointer.assert_review_admission(text) FROM PUBLIC;


CREATE OR REPLACE FUNCTION catalog_pointer.publish_local(body text,sha text,source bigint,run text,semantic text)
RETURNS TABLE(epoch bigint,active boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE old_epoch bigint; highwater bigint; current_sha text; rejected text; current_sem text;
BEGIN
    IF sha IS NULL OR source IS NULL OR run IS NULL OR body IS NULL OR semantic IS NULL OR semantic !~ '^[0-9a-f]{64}$' OR source<=0 OR
       encode(sha256(convert_to(body,'UTF8')),'hex')<>sha THEN
       RAISE EXCEPTION 'invalid catalog publication';
    END IF;
    IF (body::jsonb ? 'qaLeasePolicy' OR coalesce((body::jsonb->>'expiresAt')::bigint-(body::jsonb->>'builtAt')::bigint,0)>300000) AND
       NOT (coalesce(body::jsonb->>'localAdmissionV1','')='current-offers-and-media-v2' AND coalesce(body::jsonb->>'qaLeasePolicy','')='SPB_MSK_ISOLATED_900_V1' AND current_database()='daibilet_tc_native_stage_20261231b') THEN
        RAISE EXCEPTION 'ISOLATED_QA_NATIVE_V2_REQUIRED';
    END IF;
    SELECT p.epoch,p.source_highwater,p.digest,p.rejected_content INTO STRICT old_epoch,highwater,current_sha,rejected
    FROM catalog_pointer.pointer p WHERE p.one FOR UPDATE;
    IF body::jsonb ? 'placesV1' OR body::jsonb ? 'localAdmissionV1' THEN
        PERFORM catalog_pointer.assert_review_admission(body);
    ELSIF EXISTS(SELECT 1 FROM catalog_pointer.pointer p JOIN catalog_pointer.artifact a
                 ON a.digest=p.digest OR a.digest=p.prior_digest
                 WHERE p.one AND a.dto::jsonb ? 'placesV1') THEN
        RAISE EXCEPTION 'MANAGED_CATALOG_ADMISSION_HOLD';
    END IF;
    IF EXISTS(SELECT 1 FROM catalog_pointer.seen a WHERE a.digest=sha) THEN
        RETURN QUERY SELECT old_epoch,coalesce(current_sha=sha,false);
        RETURN;
    END IF;
    IF source<=highwater THEN RAISE EXCEPTION 'stale or conflicting source revision'; END IF;
    IF semantic=rejected THEN
        RETURN QUERY SELECT old_epoch,false;
        RETURN;
    END IF;
    SELECT a.content INTO current_sem FROM catalog_pointer.seen a WHERE a.digest=current_sha;
    INSERT INTO catalog_pointer.seen VALUES (sha,run,semantic);
    INSERT INTO catalog_pointer.artifact VALUES (sha,body,source,run);
    UPDATE catalog_pointer.pointer SET epoch=old_epoch+1,source_highwater=source,prior_digest=current_sha,digest=sha,rejected_content=CASE WHEN semantic IS DISTINCT FROM current_sem THEN NULL ELSE rejected END WHERE one;
    DELETE FROM catalog_pointer.artifact a WHERE a.digest<>sha AND a.digest IS DISTINCT FROM current_sha;
    RETURN QUERY SELECT old_epoch+1,true;
END $fn$;
CREATE OR REPLACE FUNCTION catalog_pointer.rollback_local(expected bigint,target text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE next_epoch bigint; target_body text; current_body text;
BEGIN
    SELECT a.dto INTO target_body FROM catalog_pointer.artifact a WHERE a.digest=target;
    IF target_body IS NULL THEN RAISE EXCEPTION 'unknown rollback digest'; END IF;
    IF (target_body::jsonb ? 'qaLeasePolicy' OR coalesce((target_body::jsonb->>'expiresAt')::bigint-(target_body::jsonb->>'builtAt')::bigint,0)>300000) AND
       NOT (coalesce(target_body::jsonb->>'localAdmissionV1','')='current-offers-and-media-v2' AND coalesce(target_body::jsonb->>'qaLeasePolicy','')='SPB_MSK_ISOLATED_900_V1' AND current_database()='daibilet_tc_native_stage_20261231b') THEN
        RAISE EXCEPTION 'ISOLATED_QA_NATIVE_V2_REQUIRED';
    END IF;
    SELECT a.dto INTO current_body FROM catalog_pointer.pointer p
    JOIN catalog_pointer.artifact a ON a.digest=p.digest
    WHERE p.one AND p.epoch=expected AND p.digest<>target FOR UPDATE OF p;
    IF NOT FOUND THEN RAISE EXCEPTION 'stale rollback or already active'; END IF;
    IF current_body::jsonb ? 'placesV1' OR target_body::jsonb ? 'placesV1' OR target_body::jsonb ? 'localAdmissionV1' THEN
        PERFORM catalog_pointer.assert_review_admission(target_body);
    END IF;
    UPDATE catalog_pointer.pointer p SET digest=target,prior_digest=p.digest,epoch=p.epoch+1,rejected_content=CASE WHEN (SELECT a.content FROM catalog_pointer.seen a WHERE a.digest=p.digest) = (SELECT a.content FROM catalog_pointer.seen a WHERE a.digest=target) THEN p.rejected_content ELSE (SELECT a.content FROM catalog_pointer.seen a WHERE a.digest=p.digest) END
      WHERE p.one AND p.epoch=expected AND p.digest<>target RETURNING p.epoch INTO next_epoch;
    IF NOT FOUND THEN RAISE EXCEPTION 'stale rollback or already active'; END IF;
    RETURN next_epoch;
END $fn$;

-- A revoked/expired current V2 authority cannot remain visible to a reader.
-- The healthy V2 branch uses indexed digest metadata, not JSON-parsing the
-- entire DTO on every poll. If approval disappeared, fail closed for V2.
CREATE OR REPLACE VIEW catalog_pointer.active_snapshot AS
SELECT p.epoch,a.dto,a.digest AS checksum
FROM catalog_pointer.pointer p
JOIN catalog_pointer.artifact a ON a.digest=p.digest
LEFT JOIN catalog_pointer.delivery_approval_v2 approval ON approval.body_sha256=a.digest
LEFT JOIN catalog_pointer.media_authority_v2 authority ON authority.one
WHERE p.one AND CASE WHEN approval.body_sha256 IS NOT NULL THEN
   approval.revoked_at IS NULL AND clock_timestamp()<approval.expires_at
   AND coalesce(authority.active,false) AND clock_timestamp()<authority.valid_until
   AND authority.generation=approval.media_generation
  ELSE coalesce(a.dto::jsonb->>'localAdmissionV1','')<>'current-offers-and-media-v2' END;
COMMIT;
