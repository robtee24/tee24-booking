-- Which Square account holds each card, and which account took each payment.
--
-- Each location is connected to its own Square business. A card on file (and the
-- customer that owns it) lives in exactly one Square account and can only be
-- charged through that account. Until now the console assumed a member's cards
-- were always in their own location's account, which is not true for members who
-- joined at the other location, moved, or were merged across locations.
--
--   "Location"."squareMerchantId"       the account this location is connected to
--   "PaymentMethod"."squareMerchantId"  the account that holds the card token
--   "PaymentMethod"."squareCustomerId"  the customer that owns the card in that account
--   "Charge"."squareMerchantId"         the account the payment went through (refunds follow it)
--
-- Additive; every column is nullable and existing rows are left as they are.
-- Undo:
--   DROP INDEX IF EXISTS "PaymentMethod_squareMerchantId_idx";
--   ALTER TABLE "Charge" DROP COLUMN IF EXISTS "squareMerchantId";
--   ALTER TABLE "PaymentMethod" DROP COLUMN IF EXISTS "squareCustomerId", DROP COLUMN IF EXISTS "squareMerchantId";
--   ALTER TABLE "Location" DROP COLUMN IF EXISTS "squareMerchantId";

ALTER TABLE "Location" ADD COLUMN IF NOT EXISTS "squareMerchantId" TEXT;

ALTER TABLE "PaymentMethod" ADD COLUMN IF NOT EXISTS "squareMerchantId" TEXT;
ALTER TABLE "PaymentMethod" ADD COLUMN IF NOT EXISTS "squareCustomerId" TEXT;
CREATE INDEX IF NOT EXISTS "PaymentMethod_squareMerchantId_idx" ON "PaymentMethod"("squareMerchantId");

ALTER TABLE "Charge" ADD COLUMN IF NOT EXISTS "squareMerchantId" TEXT;
