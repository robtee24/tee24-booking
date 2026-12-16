-- A family member added by a team member with only a mobile number has to finish
-- their own details (name, email, photo, waiver) the first time they sign in.
ALTER TABLE "Member" ADD COLUMN "setupRequiredAt" TIMESTAMP(3);
