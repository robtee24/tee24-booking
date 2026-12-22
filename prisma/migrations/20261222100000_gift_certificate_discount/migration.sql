-- Gift certificates: the buyer can choose a standing discount the recipient
-- qualifies for (first responder, senior, military, student…), the same one the
-- signup form offers. The recipient uploads the ID that backs it when they redeem
-- the gift. "subtotalCents" stays what was paid before tax, now after the discount.

ALTER TABLE "GiftCertificate"
  ADD COLUMN "discountId" TEXT,
  ADD COLUMN "discountName" TEXT,
  ADD COLUMN "discountCents" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "discountIdRequired" BOOLEAN NOT NULL DEFAULT false;
