-- Only disposable fixture_native, never production. No existing roles changed.
DO $$BEGIN IF current_database()<>'fixture_native' THEN RAISE EXCEPTION 'disposable fixture only'; END IF;END$$;
INSERT INTO public."Source"(id,code,name,"updatedAt") VALUES ('v2-source','TICKETSCLOUD','Fixture source',now());
INSERT INTO public."Event"(id,slug,title,kind,status,"sourceStatus","priceFromRub","ticketsVacant","updatedAt") VALUES ('v2-e','v2-e','Fixture event','RECURRING','PUBLISHED','PUBLIC',500,10,now());
INSERT INTO public."EventSession"(id,"eventId","startsAt","endsAt","sourceStatus","isActive","externalId") VALUES ('v2-s','v2-e',now()+interval '1 day',now()+interval '2 day','PUBLIC',true,'fixture-raw');
INSERT INTO public."ProviderLink"(id,"sourceId","entityKind","sessionId","externalId","externalParentId","updatedAt") VALUES ('v2-link','v2-source','SESSION','v2-s','fixture-session','fixture-parent',now());
INSERT INTO public."EventOffer"(id,"eventId","sourceCode",title,"priceRub","widgetUrl",active) VALUES ('v2-o','v2-e','TICKETSCLOUD','Fixture offer',500,'https://ticketscloud.org/v1/widgets/common?token=fixture&event=fixture-session',true);
INSERT INTO catalog_pointer.media_authority_v2 VALUES(true,repeat('a',64),true,now()+interval '1 hour');
CREATE TEMP TABLE cuts(name text PRIMARY KEY,body text,sha text,semantic text);
DO $$DECLARE offer_hash text; body text; name text; media_hash text; i integer;BEGIN
  SELECT encode(sha256(convert_to('['||concat_ws(',',to_json("eventId")::text,to_json(id)::text,to_json("sourceCode"::text)::text,to_json(title)::text,to_json("priceRub")::text,coalesce(to_json("oldPriceRub")::text,'null'),to_json(regexp_replace("widgetUrl",'^https://ticketscloud\.org/','https://ticketscloud.com/'))::text,coalesce(to_json("deeplinkUrl")::text,'null'))||']','UTF8')),'hex') INTO offer_hash FROM public."EventOffer" WHERE id='v2-o';
  FOR i IN 1..3 LOOP
    name:=chr(64+i); media_hash:=repeat(chr(97+i),64);
    body:=jsonb_build_object('version',3,'localAdmissionV1','current-offers-and-media-v2','localMediaAuthorityV2',jsonb_build_object('generation',repeat('a',64),'authoritySha256',media_hash),'builtAt',i,'expiresAt',i+300000,'sessions',jsonb_build_array(jsonb_build_object('id','v2-e','title',name,'imageUrl','/images/fixture.png','purchaseUrl','https://ticketscloud.com/v1/widgets/common?token=fixture&event=fixture-session','upcomingSlots',jsonb_build_array(jsonb_build_object('id','v2-s','eventId','v2-e','startsAt',(SELECT to_char("startsAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') FROM public."EventSession" WHERE id='v2-s'),'purchaseUrl','https://ticketscloud.com/v1/widgets/common?token=fixture&event=fixture-session')))),'placesV1',jsonb_build_object('cities',jsonb_build_object()),'commercialOffers',jsonb_build_array(jsonb_build_object('eventId','v2-e','offerId','v2-o','sha256',offer_hash)))::text;
    INSERT INTO cuts VALUES(name,body,encode(sha256(convert_to(body,'UTF8')),'hex'),repeat(chr(99+i),64));
    INSERT INTO catalog_pointer.delivery_approval_v2 VALUES(encode(sha256(convert_to(body,'UTF8')),'hex'),repeat('a',64),media_hash,catalog_pointer.commercial_witness_v2(body),now()+interval '1 hour',NULL);
  END LOOP;
END$$;
-- One existing pointer; no second catalogue pointer. Exact existing function signatures.
DO $$DECLARE a cuts%ROWTYPE;b cuts%ROWTYPE;c cuts%ROWTYPE;got record;ep bigint;wrong_body text;wrong_sha text;BEGIN
  SELECT * INTO a FROM cuts WHERE name='A';SELECT * INTO b FROM cuts WHERE name='B';SELECT * INTO c FROM cuts WHERE name='C';
  SELECT * INTO got FROM catalog_pointer.publish_local(a.body,a.sha,1,'v2-A',a.semantic); IF got.epoch<>1 OR NOT got.active THEN RAISE EXCEPTION 'A failed';END IF;
  SELECT * INTO got FROM catalog_pointer.publish_local(b.body,b.sha,2,'v2-B',b.semantic); IF got.epoch<>2 OR NOT got.active THEN RAISE EXCEPTION 'B failed';END IF;
  ep:=catalog_pointer.rollback_local(2,a.sha);IF ep<>3 THEN RAISE EXCEPTION 'A rollback failed';END IF;
  IF NOT EXISTS(SELECT 1 FROM catalog_pointer.pointer WHERE one AND epoch=3 AND digest=a.sha AND prior_digest=b.sha) THEN RAISE EXCEPTION 'A pointer mismatch';END IF;
  BEGIN PERFORM catalog_pointer.publish_local(c.body||' ',encode(sha256(convert_to(c.body||' ','UTF8')),'hex'),3,'v2-bad-body',c.semantic);RAISE EXCEPTION 'unapproved body accepted';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'INDEPENDENT_BODY_APPROVAL_HOLD' THEN RAISE;END IF;END;
  wrong_body:=jsonb_set(c.body::jsonb,'{sessions,0,upcomingSlots,0,purchaseUrl}','"https://ticketscloud.com/v1/widgets/common?token=fixture&event=foreign-session"'::jsonb)::text;
  wrong_sha:=encode(sha256(convert_to(wrong_body,'UTF8')),'hex');
  INSERT INTO catalog_pointer.delivery_approval_v2 SELECT wrong_sha,media_generation,media_authority_sha256,commercial_sha256,expires_at,NULL FROM catalog_pointer.delivery_approval_v2 WHERE body_sha256=c.sha;
  BEGIN PERFORM catalog_pointer.publish_local(wrong_body,wrong_sha,3,'v2-wrong-slot',c.semantic);RAISE EXCEPTION 'approved foreign slot URL accepted';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'COMMERCIAL_SLOT_URL_HOLD' THEN RAISE;END IF;END;
  wrong_body:=jsonb_set(c.body::jsonb,'{sessions,0,upcomingSlots,0,startsAt}','"2000-01-01T00:00:00.000Z"'::jsonb)::text;
  BEGIN PERFORM catalog_pointer.commercial_witness_v2(wrong_body); RAISE EXCEPTION 'wrong slot instant accepted'; EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'COMMERCIAL_SLOT_HOLD' THEN RAISE; END IF; END;
  UPDATE catalog_pointer.media_authority_v2 SET active=false WHERE one;
  BEGIN PERFORM catalog_pointer.rollback_local(3,b.sha);RAISE EXCEPTION 'revoked media accepted';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'CURRENT_MEDIA_AUTHORITY_HOLD' THEN RAISE;END IF;END;
  UPDATE catalog_pointer.media_authority_v2 SET active=true WHERE one;
  UPDATE public."ProviderLink" SET "externalId"='changed-session' WHERE id='v2-link';
  BEGIN PERFORM catalog_pointer.rollback_local(3,b.sha);RAISE EXCEPTION 'changed provider link accepted';EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT IN ('COMMERCIAL_WITNESS_HOLD','COMMERCIAL_SLOT_URL_HOLD') THEN RAISE;END IF;END;
  UPDATE public."ProviderLink" SET "externalId"='fixture-session' WHERE id='v2-link';
  UPDATE public."EventSession" SET "isActive"=false WHERE id='v2-s';
  BEGIN PERFORM catalog_pointer.rollback_local(3,b.sha);RAISE EXCEPTION 'changed slot accepted';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'COMMERCIAL_SLOT_HOLD' THEN RAISE;END IF;END;
  UPDATE public."EventSession" SET "isActive"=true WHERE id='v2-s';
  UPDATE public."EventSession" SET "sourceStatus"='STAND_BY' WHERE id='v2-s';
  BEGIN PERFORM catalog_pointer.rollback_local(3,b.sha);RAISE EXCEPTION 'blocked slot accepted';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'COMMERCIAL_SLOT_HOLD' THEN RAISE;END IF;END;
  UPDATE public."EventSession" SET "sourceStatus"='PUBLIC',"cancelledAt"=now() WHERE id='v2-s';
  BEGIN PERFORM catalog_pointer.rollback_local(3,b.sha);RAISE EXCEPTION 'cancelled slot accepted';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'COMMERCIAL_SLOT_HOLD' THEN RAISE;END IF;END;
  UPDATE public."EventSession" SET "cancelledAt"=NULL,"archivedAt"=now() WHERE id='v2-s';
  BEGIN PERFORM catalog_pointer.rollback_local(3,b.sha);RAISE EXCEPTION 'archived slot accepted';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'COMMERCIAL_SLOT_HOLD' THEN RAISE;END IF;END;
  UPDATE public."EventSession" SET "archivedAt"=NULL WHERE id='v2-s';
  UPDATE public."EventOffer" SET "priceRub"=600 WHERE id='v2-o';
  BEGIN PERFORM catalog_pointer.rollback_local(3,b.sha);RAISE EXCEPTION 'changed offer accepted';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'COMMERCIAL_IDENTITY_HOLD' THEN RAISE;END IF;END;
  UPDATE public."EventOffer" SET "priceRub"=500 WHERE id='v2-o';
  UPDATE catalog_pointer.delivery_approval_v2 SET revoked_at=now() WHERE body_sha256=b.sha;
  BEGIN PERFORM catalog_pointer.rollback_local(3,b.sha);RAISE EXCEPTION 'revoked body accepted';EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'INDEPENDENT_BODY_APPROVAL_HOLD' THEN RAISE;END IF;END;
  IF NOT EXISTS(SELECT 1 FROM catalog_pointer.pointer WHERE one AND epoch=3 AND digest=a.sha AND prior_digest=b.sha) THEN RAISE EXCEPTION 'rejection changed pointer';END IF;
  RAISE NOTICE 'PASS A/B/A and ten rejection gates preserve pointer';
END$$;
-- Separate synthetic publisher only, not any existing application role.
DO $$BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='fixture_v2_publisher') THEN CREATE ROLE fixture_v2_publisher NOLOGIN;END IF;END$$;
GRANT USAGE ON SCHEMA catalog_pointer TO fixture_v2_publisher;
GRANT EXECUTE ON FUNCTION catalog_pointer.publish_local(text,text,bigint,text,text) TO fixture_v2_publisher;
DO $$BEGIN
 IF has_table_privilege('fixture_v2_publisher','catalog_pointer.delivery_approval_v2','INSERT,UPDATE,DELETE,SELECT') OR
    has_table_privilege('fixture_v2_publisher','catalog_pointer.media_authority_v2','INSERT,UPDATE,DELETE,SELECT') OR
    has_function_privilege('fixture_v2_publisher','catalog_pointer.commercial_witness_v2(text)','EXECUTE') OR
    has_function_privilege('fixture_v2_publisher','catalog_pointer.rollback_local(bigint,text)','EXECUTE') THEN RAISE EXCEPTION 'publisher privilege leak';END IF;
 RAISE NOTICE 'PASS publisher has no approval/authority/witness/rollback access';
END$$;
-- Owner approves exact body before switching to restricted publisher.
WITH active AS (SELECT dto::jsonb body FROM catalog_pointer.active_snapshot),
cut AS (SELECT jsonb_set(jsonb_set(body,'{builtAt}','3'::jsonb),'{sessions,0,title}','"D"'::jsonb)::text body FROM active)
SELECT body,encode(sha256(convert_to(body,'UTF8')),'hex') sha FROM cut \gset
INSERT INTO catalog_pointer.delivery_approval_v2 VALUES(:'sha',repeat('a',64),repeat('b',64),catalog_pointer.commercial_witness_v2(:'body'),now()+interval '1 hour',NULL);
SET ROLE fixture_v2_publisher;
SELECT * FROM catalog_pointer.publish_local(:'body',:'sha',3,'v2-D',repeat('f',64));
RESET ROLE;
DO $$BEGIN IF NOT EXISTS(SELECT 1 FROM catalog_pointer.pointer WHERE one AND epoch=4) THEN RAISE EXCEPTION 'restricted publisher failed'; END IF; RAISE NOTICE 'PASS restricted publisher native transaction'; END$$;