-- When a member first signed in on a bay kiosk on a visit's day. A limited membership
-- (The Noonan) uses a visit on the day of a bay sign-in, not when the door is opened.
-- Safe to run more than once.
ALTER TABLE "Visit" ADD COLUMN IF NOT EXISTS "bayCheckInAt" TIMESTAMP(3);

-- Sign-ins so far (the kiosks went live on Dec 11, 2026).
-- 1. A visit the kiosk created is a sign-in.
UPDATE "Visit" SET "bayCheckInAt" = "enteredAt" WHERE "source" = 'BAY_APP' AND "bayCheckInAt" IS NULL;

-- 2. A door check-in the member followed with a kiosk sign-in the same day at the same club.
UPDATE "Visit" v
SET "bayCheckInAt" = s.first_sign_in
FROM (
  SELECT v2."id", MIN(bs."startedAt") AS first_sign_in
  FROM "Visit" v2
  JOIN "Location" l ON l."id" = v2."locationId"
  JOIN "BaySession" bs
    ON bs."memberId" = v2."memberId"
   AND bs."locationId" = v2."locationId"
   AND ((bs."startedAt" AT TIME ZONE 'UTC') AT TIME ZONE COALESCE(NULLIF(l."timezone", ''), 'America/New_York'))::date
     = ((v2."enteredAt" AT TIME ZONE 'UTC') AT TIME ZONE COALESCE(NULLIF(l."timezone", ''), 'America/New_York'))::date
  WHERE v2."bayCheckInAt" IS NULL AND v2."memberId" IS NOT NULL AND v2."enteredAt" >= TIMESTAMP '2026-12-10 00:00:00'
  GROUP BY v2."id"
) s
WHERE v."id" = s."id";

-- 3. A member added to someone else's bay ("Add another member").
UPDATE "Visit" v
SET "bayCheckInAt" = s.first_sign_in
FROM (
  SELECT v2."id", MIN(c."createdAt") AS first_sign_in
  FROM "Visit" v2
  JOIN "Location" l ON l."id" = v2."locationId"
  JOIN "BookingCompanion" c ON c."memberId" = v2."memberId"
  JOIN "Booking" b ON b."id" = c."bookingId" AND b."locationId" = v2."locationId"
  WHERE v2."bayCheckInAt" IS NULL AND v2."memberId" IS NOT NULL AND v2."enteredAt" >= TIMESTAMP '2026-12-10 00:00:00'
    AND ((c."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE COALESCE(NULLIF(l."timezone", ''), 'America/New_York'))::date
      = ((v2."enteredAt" AT TIME ZONE 'UTC') AT TIME ZONE COALESCE(NULLIF(l."timezone", ''), 'America/New_York'))::date
  GROUP BY v2."id"
) s
WHERE v."id" = s."id";
