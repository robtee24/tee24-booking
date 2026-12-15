-- What a group reports about the bay when they sign in at the kiosk (kiosk 1.5.7+):
-- is it clean, was anything left behind, does everything work.
--
-- One row per sign-in that answered. "previousBookingId" is the group that had
-- the bay before, when there was one to tell. The two texts to that group (pick
-- up after yourselves / you left something) are written here when they are
-- decided, with the time they are due (held until 9 AM when the report comes in
-- at night) and the time they were sent.
--
-- Additive. Safe to run twice. Undo: DROP TABLE "BayCheckReport";

CREATE TABLE IF NOT EXISTS "BayCheckReport" (
    "id" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "bayNumber" INTEGER NOT NULL,
    "deviceId" TEXT NOT NULL,
    "sessionId" TEXT,
    "bookingId" TEXT,
    "memberId" TEXT,
    "reporterName" TEXT NOT NULL DEFAULT '',
    "previousBookingId" TEXT,
    "clean" BOOLEAN NOT NULL,
    "dirtyItems" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "leftBehind" BOOLEAN NOT NULL,
    "leftItems" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "leftOther" TEXT,
    "workingOrder" BOOLEAN NOT NULL,
    "brokenItems" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "dirtyText" TEXT,
    "dirtyTextDueAt" TIMESTAMP(3),
    "dirtyTextSentAt" TIMESTAMP(3),
    "leftText" TEXT,
    "leftTextDueAt" TIMESTAMP(3),
    "leftTextSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BayCheckReport_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "BayCheckReport_sessionId_key" ON "BayCheckReport"("sessionId");
CREATE INDEX IF NOT EXISTS "BayCheckReport_locationId_createdAt_idx" ON "BayCheckReport"("locationId", "createdAt");
CREATE INDEX IF NOT EXISTS "BayCheckReport_bookingId_idx" ON "BayCheckReport"("bookingId");
CREATE INDEX IF NOT EXISTS "BayCheckReport_previousBookingId_idx" ON "BayCheckReport"("previousBookingId");
CREATE INDEX IF NOT EXISTS "BayCheckReport_dirtyTextDueAt_idx" ON "BayCheckReport"("dirtyTextDueAt");
CREATE INDEX IF NOT EXISTS "BayCheckReport_leftTextDueAt_idx" ON "BayCheckReport"("leftTextDueAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'BayCheckReport_locationId_fkey') THEN
    ALTER TABLE "BayCheckReport" ADD CONSTRAINT "BayCheckReport_locationId_fkey"
      FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Same access rule as every other table: only the app's runtime role.
ALTER TABLE "BayCheckReport" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'BayCheckReport' AND policyname = 'tee24_app_all') THEN
    CREATE POLICY tee24_app_all ON "BayCheckReport" FOR ALL TO tee24_app USING (true) WITH CHECK (true);
  END IF;
END $$;
