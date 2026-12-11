-- Bay kiosk sign-in (kiosk 1.5).
--
-- "BaySession": who is signed in at a bay kiosk, so a member can be signed in on
-- one kiosk at a time, an admin or a PGA membership holder can play without a
-- guest limit, and Sign Out on the kiosk ends the session.
--
-- "MembershipPlan"."bayUnlimitedGuests": holders of the plan have no guest limit
-- at the bay. Pre-set on plans with "PGA" in the name; editable under
-- Admin -> Members -> Memberships -> plan -> Guests.
--
-- "BookingCompanion"."unlimitedGuests": the same, remembered for a member who
-- was added to someone else's bay.
--
-- Additive: nothing reads these until a location has "Sign in at Play" or
-- "Enable bay kiosk" switched on.
-- Undo: DROP TABLE "BaySession";
--       ALTER TABLE "MembershipPlan" DROP COLUMN "bayUnlimitedGuests";
--       ALTER TABLE "BookingCompanion" DROP COLUMN "unlimitedGuests";

CREATE TABLE IF NOT EXISTS "BaySession" (
  "id"              TEXT NOT NULL,
  "locationId"      TEXT NOT NULL,
  "bayNumber"       INTEGER NOT NULL,
  "deviceId"        TEXT NOT NULL,
  "bookingId"       TEXT,
  "bookingRole"     TEXT,
  "memberId"        TEXT,
  "adminId"         TEXT,
  "kind"            TEXT NOT NULL,
  "firstName"       TEXT NOT NULL DEFAULT '',
  "lastInitial"     TEXT NOT NULL DEFAULT '',
  "unlimitedGuests" BOOLEAN NOT NULL DEFAULT false,
  "startedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastActiveAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt"         TIMESTAMP(3),
  "endReason"       TEXT,
  CONSTRAINT "BaySession_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "BaySession_deviceId_endedAt_idx" ON "BaySession"("deviceId", "endedAt");
CREATE INDEX IF NOT EXISTS "BaySession_memberId_endedAt_idx" ON "BaySession"("memberId", "endedAt");
CREATE INDEX IF NOT EXISTS "BaySession_bookingId_idx" ON "BaySession"("bookingId");

-- Same access rule as every other table: only the app's runtime role.
ALTER TABLE "BaySession" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'BaySession' AND policyname = 'tee24_app_all') THEN
    CREATE POLICY tee24_app_all ON "BaySession" FOR ALL TO tee24_app USING (true) WITH CHECK (true);
  END IF;
END $$;

ALTER TABLE "MembershipPlan" ADD COLUMN IF NOT EXISTS "bayUnlimitedGuests" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "BookingCompanion" ADD COLUMN IF NOT EXISTS "unlimitedGuests" BOOLEAN NOT NULL DEFAULT false;

-- The PGA membership. \m and \M are word boundaries, so "PGA Professional" matches and "Upgrade" does not.
UPDATE "MembershipPlan" SET "bayUnlimitedGuests" = true WHERE "name" ~* '\mPGA\M';
