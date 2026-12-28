-- League: a scorecard the bay cannot read is kept, not turned away.
--
-- "LeaguePendingCard": one row per player whose score could not be read off
-- the card they submitted at the bay. It holds the screenshot the kiosk took,
-- the name and phone typed at the kiosk, and whether they chose to play for
-- money or for free. Staff enter the score from the screenshot (Admin ->
-- League -> Scores); until then no score exists and nothing is charged.
--
-- Additive. Undo: DROP TABLE "LeaguePendingCard";

CREATE TABLE IF NOT EXISTS "LeaguePendingCard" (
    "id" TEXT NOT NULL,
    "leagueId" TEXT NOT NULL,
    "weekId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "play" TEXT NOT NULL DEFAULT 'MONEY',
    "imageId" TEXT,
    "reason" TEXT,
    "ocrText" JSONB,
    "ocrSettings" JSONB,
    "locationId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "scoreId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "heldNoticeAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeaguePendingCard_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "LeaguePendingCard_weekId_status_idx" ON "LeaguePendingCard"("weekId", "status");
CREATE INDEX IF NOT EXISTS "LeaguePendingCard_leagueId_status_idx" ON "LeaguePendingCard"("leagueId", "status");
CREATE INDEX IF NOT EXISTS "LeaguePendingCard_playerId_idx" ON "LeaguePendingCard"("playerId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LeaguePendingCard_leagueId_fkey') THEN
    ALTER TABLE "LeaguePendingCard" ADD CONSTRAINT "LeaguePendingCard_leagueId_fkey" FOREIGN KEY ("leagueId") REFERENCES "League"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LeaguePendingCard_weekId_fkey') THEN
    ALTER TABLE "LeaguePendingCard" ADD CONSTRAINT "LeaguePendingCard_weekId_fkey" FOREIGN KEY ("weekId") REFERENCES "LeagueWeek"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LeaguePendingCard_playerId_fkey') THEN
    ALTER TABLE "LeaguePendingCard" ADD CONSTRAINT "LeaguePendingCard_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "LeaguePlayer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LeaguePendingCard_imageId_fkey') THEN
    ALTER TABLE "LeaguePendingCard" ADD CONSTRAINT "LeaguePendingCard_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "LeagueScorecardImage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Same access rule as every other table: only the app's runtime role.
ALTER TABLE "LeaguePendingCard" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'LeaguePendingCard' AND policyname = 'tee24_app_all') THEN
    CREATE POLICY tee24_app_all ON "LeaguePendingCard" FOR ALL TO tee24_app USING (true) WITH CHECK (true);
  END IF;
END $$;
