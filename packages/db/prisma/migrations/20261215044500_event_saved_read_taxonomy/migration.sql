ALTER TABLE "Event"
  ADD COLUMN "catalogReadSubtype" TEXT,
  ADD COLUMN "catalogReadPreparedAt" TIMESTAMP(3);

ALTER TABLE "Event" ADD CONSTRAINT "Event_catalog_read_taxonomy_check" CHECK (
  "catalogReadSubtype" IS NULL OR (
    "catalogReadPreparedAt" IS NOT NULL AND "catalogReadSubtype" IN (
      'concerts','performances','shows','festivals','exhibitions','museums',
      'excursions','entertainment','active-leisure'
    )
  )
);
