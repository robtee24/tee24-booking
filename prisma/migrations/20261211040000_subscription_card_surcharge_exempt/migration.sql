-- Additive: renewals of a membership flagged here skip the location's card surcharge.
ALTER TABLE "MembershipSubscription" ADD COLUMN "cardSurchargeExempt" BOOLEAN NOT NULL DEFAULT false;
