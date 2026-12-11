-- A kiosk (1.5.3+) reports the update it has downloaded but Windows will not let it
-- install, so the admin's bay list can show it. Additive; safe to run twice.
ALTER TABLE "BayAppRegistration" ADD COLUMN IF NOT EXISTS "updateBlockedVersion" TEXT;
ALTER TABLE "BayAppRegistration" ADD COLUMN IF NOT EXISTS "updateBlockedAt" TIMESTAMP(3);
