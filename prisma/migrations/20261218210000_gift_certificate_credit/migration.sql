-- A gift redeemed by someone who already has a membership goes toward their upcoming payments
-- instead of starting a second membership.
--   redeemedAs:  MEMBERSHIP (started a membership or pass) | CREDIT (toward an existing membership) | MANUAL (closed by the team)
--   creditCents: what is still left of the gift to come off upcoming payments (before tax).
ALTER TABLE "GiftCertificate" ADD COLUMN "redeemedAs" TEXT;
ALTER TABLE "GiftCertificate" ADD COLUMN "creditCents" INTEGER NOT NULL DEFAULT 0;
UPDATE "GiftCertificate" SET "redeemedAs" = CASE WHEN "redeemedSubscriptionId" IS NOT NULL THEN 'MEMBERSHIP' ELSE 'MANUAL' END WHERE "status" = 'REDEEMED';
CREATE INDEX "GiftCertificate_redeemedMemberId_idx" ON "GiftCertificate"("redeemedMemberId");
