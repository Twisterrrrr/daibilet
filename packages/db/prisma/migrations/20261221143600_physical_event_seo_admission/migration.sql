-- Additive only: existing records stay NULL, without backfill or default change.
ALTER TABLE "Event" ADD COLUMN "seoImportPending" BOOLEAN;
