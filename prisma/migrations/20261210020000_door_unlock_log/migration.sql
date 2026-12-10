-- Member activity log: keep every door unlock, not just the per-visit count.
--
-- Until now an unlock only bumped "Visit"."unlockCount", so the time of each
-- unlock was lost — and because the Kisi sync re-reads the last five minutes of
-- events on every run, a repeat unlock could be counted again and again.
-- "DoorUnlock" stores one row per unlock, keyed by Kisi's event id.
--
-- Additive. Undo: DROP TABLE "DoorUnlock";

CREATE TABLE IF NOT EXISTS "DoorUnlock" (
  "id"          TEXT NOT NULL,
  "memberId"    TEXT NOT NULL,
  "locationId"  TEXT,
  "doorId"      TEXT,
  "visitId"     TEXT,
  "source"      TEXT NOT NULL,
  "result"      TEXT NOT NULL DEFAULT 'UNLOCKED',
  "reason"      TEXT,
  "kisiEventId" TEXT,
  "occurredAt"  TIMESTAMP(3) NOT NULL,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DoorUnlock_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "DoorUnlock_kisiEventId_key" ON "DoorUnlock"("kisiEventId");
CREATE INDEX IF NOT EXISTS "DoorUnlock_memberId_occurredAt_idx" ON "DoorUnlock"("memberId", "occurredAt");
CREATE INDEX IF NOT EXISTS "DoorUnlock_visitId_idx" ON "DoorUnlock"("visitId");
CREATE INDEX IF NOT EXISTS "DoorUnlock_locationId_source_occurredAt_idx" ON "DoorUnlock"("locationId", "source", "occurredAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DoorUnlock_memberId_fkey') THEN
    ALTER TABLE "DoorUnlock" ADD CONSTRAINT "DoorUnlock_memberId_fkey"
      FOREIGN KEY ("memberId") REFERENCES "Member"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DoorUnlock_doorId_fkey') THEN
    ALTER TABLE "DoorUnlock" ADD CONSTRAINT "DoorUnlock_doorId_fkey"
      FOREIGN KEY ("doorId") REFERENCES "Door"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Same access rule as every other table: only the app's runtime role.
ALTER TABLE "DoorUnlock" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'DoorUnlock' AND policyname = 'tee24_app_all') THEN
    CREATE POLICY tee24_app_all ON "DoorUnlock" FOR ALL TO tee24_app USING (true) WITH CHECK (true);
  END IF;
END $$;

-- History. Each existing door check-in becomes its first unlock…
INSERT INTO "DoorUnlock" ("id", "memberId", "locationId", "doorId", "visitId", "source", "kisiEventId", "occurredAt")
SELECT 'du_' || v."id", v."memberId", v."locationId", v."doorId", v."id", v."source", v."kisiEventId", v."enteredAt"
FROM "Visit" v
WHERE v."memberId" IS NOT NULL AND v."source" IN ('KISI', 'MOBILE_APP')
ON CONFLICT DO NOTHING;

-- …and, where the door was opened again during the visit, the most recent
-- unlock (the only other time that was kept).
INSERT INTO "DoorUnlock" ("id", "memberId", "locationId", "doorId", "visitId", "source", "occurredAt")
SELECT 'du_last_' || v."id", v."memberId", v."locationId", v."doorId", v."id", v."source", v."dedupedFromAt"
FROM "Visit" v
WHERE v."memberId" IS NOT NULL AND v."source" IN ('KISI', 'MOBILE_APP')
  AND v."unlockCount" > 1 AND v."dedupedFromAt" IS NOT NULL AND v."dedupedFromAt" <> v."enteredAt"
ON CONFLICT DO NOTHING;
