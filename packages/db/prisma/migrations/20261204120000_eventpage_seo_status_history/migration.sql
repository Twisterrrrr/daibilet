CREATE TABLE "EventPageSeoStatusHistory" (
  id TEXT PRIMARY KEY,
  "eventPageId" TEXT NOT NULL,
  "previousSeoStatus" TEXT NOT NULL CHECK ("previousSeoStatus" IN ('INDEXABLE', 'NOINDEX')),
  "newSeoStatus" TEXT NOT NULL CHECK ("newSeoStatus" IN ('INDEXABLE', 'NOINDEX')),
  reason TEXT NOT NULL,
  "hasActiveSaleableSessions" BOOLEAN NOT NULL,
  "hasActiveSaleableProduct" BOOLEAN NOT NULL,
  "recalculatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "algorithmVersion" TEXT NOT NULL,
  CHECK ("previousSeoStatus" <> "newSeoStatus")
);

CREATE INDEX "EventPageSeoStatusHistory_eventPageId_recalculatedAt_idx"
  ON "EventPageSeoStatusHistory" ("eventPageId", "recalculatedAt");

CREATE INDEX "EventPageSeoStatusHistory_recalculatedAt_idx"
  ON "EventPageSeoStatusHistory" ("recalculatedAt");

CREATE FUNCTION prevent_eventpage_seo_status_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'EventPage SEO status history is append-only';
END;
$$;

CREATE TRIGGER "EventPageSeoStatusHistory_append_only"
  BEFORE UPDATE OR DELETE ON "EventPageSeoStatusHistory"
  FOR EACH ROW EXECUTE FUNCTION prevent_eventpage_seo_status_history_mutation();
