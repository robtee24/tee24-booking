-- The screenshot a too-many-players alert was raised from (kiosk 1.5.6+).
--
-- "GuestViolation"."evidence": what the kiosk read off GSPro's screen: the size
-- of the screen, the rows of the player list it counted, and when.
-- "GuestViolationImage": the picture itself, apart from the alert so that lists
-- of alerts never load it.
--
-- Additive; alerts from kiosks up to 1.5.5 simply have neither. Safe to run twice.
-- Undo: DROP TABLE "GuestViolationImage";
--       ALTER TABLE "GuestViolation" DROP COLUMN "evidence";

ALTER TABLE "GuestViolation" ADD COLUMN IF NOT EXISTS "evidence" JSONB;

CREATE TABLE IF NOT EXISTS "GuestViolationImage" (
  "id"          TEXT NOT NULL,
  "violationId" TEXT NOT NULL,
  "mimeType"    TEXT NOT NULL,
  "sizeBytes"   INTEGER NOT NULL,
  "data"        BYTEA NOT NULL,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GuestViolationImage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "GuestViolationImage_violationId_key" ON "GuestViolationImage"("violationId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'GuestViolationImage_violationId_fkey') THEN
    ALTER TABLE "GuestViolationImage"
      ADD CONSTRAINT "GuestViolationImage_violationId_fkey" FOREIGN KEY ("violationId") REFERENCES "GuestViolation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Same access rule as every other table: only the app's runtime role.
ALTER TABLE "GuestViolationImage" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'GuestViolationImage' AND policyname = 'tee24_app_all') THEN
    CREATE POLICY tee24_app_all ON "GuestViolationImage" FOR ALL TO tee24_app USING (true) WITH CHECK (true);
  END IF;
END $$;
