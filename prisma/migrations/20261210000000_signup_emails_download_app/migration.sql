-- Signup emails now send new members to download the Tee24 app, with the App Store
-- and Google Play links.
--
-- System templates are copied into "MessageTemplate" the first time they are used, and
-- the copy is what gets sent, so changing the default in lib/system-templates.ts is not
-- enough: the copies are rewritten here. Only copies that still hold the previous default
-- are touched, so wording edited in Admin -> Messaging is left as it is.
-- (lib/signup-email-templates.test.ts checks this text matches the code default.)

-- Welcome / account access: the email every new signup receives.
UPDATE "MessageTemplate"
SET "body" = 'Hi {first_name},<br><br>Welcome to {location_name}! <strong>{plan_name}</strong> is all set and your account is ready.<br><br><strong>Next step: download the Tee24 app.</strong> It is your door key. Sign in with your mobile number (no password) and unlock the door from your phone, 24/7.<br><br>iPhone: <a href="https://apps.apple.com/us/app/tee24/id6828536967"><strong>Download on the App Store</strong></a><br>Android: <a href="https://play.google.com/store/apps/details?id=golf.tee24.members"><strong>Get it on Google Play</strong></a><br><br><strong>Your account:</strong> <a href="{portal_url}">{portal_url}</a> — book bays, manage your membership and card on file, and find your signed waiver.<br><br>Your referral code is <strong>{referral_code}</strong> — share it with friends.<br><br>See you on the sim!', "updatedAt" = CURRENT_TIMESTAMP
WHERE "category" = 'SYSTEM' AND "eventKey" = 'member.welcome' AND "channel" = 'EMAIL'
  AND "body" = 'Hi {first_name},<br><br>Welcome to {location_name}! <strong>{plan_name}</strong> is all set and your account is ready.<br><br><strong>Getting in:</strong> the Tee24 members app is your door key — sign in with your mobile number (no password) and unlock the door from your phone, 24/7.<br><br><strong>Your account:</strong> <a href="{portal_url}">{portal_url}</a> — book bays, manage your membership and card on file, and find your signed waiver.<br><br>Your referral code is <strong>{referral_code}</strong> — share it with friends.<br><br>See you on the sim!';

-- Signup received (off by default).
UPDATE "MessageTemplate"
SET "body" = 'Hi {first_name},<br><br>Thanks for signing up at {location_name}. <strong>Next step: download the Tee24 app.</strong> It is your door key. Sign in with your mobile number (no password) to unlock the door from your phone.<br><br>iPhone: <a href="https://apps.apple.com/us/app/tee24/id6828536967"><strong>Download on the App Store</strong></a><br>Android: <a href="https://play.google.com/store/apps/details?id=golf.tee24.members"><strong>Get it on Google Play</strong></a><br><br>We''ll send your welcome details shortly.<br><br>Portal: <a href="{portal_url}">{portal_url}</a>', "updatedAt" = CURRENT_TIMESTAMP
WHERE "category" = 'SYSTEM' AND "eventKey" = 'member.signup' AND "channel" = 'EMAIL'
  AND "body" = 'Hi {first_name},<br><br>Thanks for signing up at {location_name}. We''ll send your welcome details shortly.<br><br>Portal: <a href="{portal_url}">{portal_url}</a>';
