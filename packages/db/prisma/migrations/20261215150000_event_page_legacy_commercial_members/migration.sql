ALTER TABLE "EventPage" ADD COLUMN "legacyCommercialEventIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
