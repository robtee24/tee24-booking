-- Gift certificates: a membership or day pass bought for someone else on the public
-- gift page. The buyer pays up front; the recipient redeems it by signing up with the
-- mobile number it was bought for (nothing to pay, no card), and a gifted membership
-- ends by itself after the months that were paid for.
--
-- Separate from "GiftCard" (the stored-value card sold at the counter), which is untouched.
--
-- Additive. Safe to run twice. Undo: DROP TABLE "GiftCertificate";

CREATE TABLE IF NOT EXISTS "GiftCertificate" (
    "id" TEXT NOT NULL,
    "number" SERIAL NOT NULL,
    "token" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "organizationId" TEXT,
    "locationId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "planName" TEXT NOT NULL,
    "productType" TEXT NOT NULL,
    "guestCount" INTEGER NOT NULL DEFAULT 0,
    "months" INTEGER,
    "unitCents" INTEGER NOT NULL,
    "subtotalCents" INTEGER NOT NULL,
    "taxCents" INTEGER NOT NULL DEFAULT 0,
    "surchargeCents" INTEGER NOT NULL DEFAULT 0,
    "totalCents" INTEGER NOT NULL,
    "recipientName" TEXT NOT NULL,
    "recipientPhone" TEXT NOT NULL,
    "message" TEXT,
    "buyerName" TEXT NOT NULL,
    "buyerEmail" TEXT NOT NULL,
    "buyerPhone" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "saleId" TEXT,
    "chargeId" TEXT,
    "paidAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "redeemedAt" TIMESTAMP(3),
    "redeemedMemberId" TEXT,
    "redeemedSubscriptionId" TEXT,
    "redeemedEndsAt" TIMESTAMP(3),
    "adminNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GiftCertificate_pkey" PRIMARY KEY ("id")
);

-- Certificate numbers start at GC-1001 rather than GC-1. Only moved while the table is empty.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "GiftCertificate") THEN
    PERFORM setval(pg_get_serial_sequence('"GiftCertificate"', 'number'), 1000, true);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "GiftCertificate_number_key" ON "GiftCertificate"("number");
CREATE UNIQUE INDEX IF NOT EXISTS "GiftCertificate_token_key" ON "GiftCertificate"("token");
CREATE UNIQUE INDEX IF NOT EXISTS "GiftCertificate_attemptId_key" ON "GiftCertificate"("attemptId");
CREATE INDEX IF NOT EXISTS "GiftCertificate_recipientPhone_status_idx" ON "GiftCertificate"("recipientPhone", "status");
CREATE INDEX IF NOT EXISTS "GiftCertificate_locationId_createdAt_idx" ON "GiftCertificate"("locationId", "createdAt");
CREATE INDEX IF NOT EXISTS "GiftCertificate_redeemedSubscriptionId_idx" ON "GiftCertificate"("redeemedSubscriptionId");

-- Same access rule as every other table: only the app's runtime role.
ALTER TABLE "GiftCertificate" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'GiftCertificate' AND policyname = 'tee24_app_all') THEN
    CREATE POLICY tee24_app_all ON "GiftCertificate" FOR ALL TO tee24_app USING (true) WITH CHECK (true);
  END IF;
END $$;
