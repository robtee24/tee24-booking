-- A new member now gets one email and one text when they sign up, instead of five messages:
-- the welcome. Its email confirms what they bought and carries the receipt ({receipt}), and
-- its text confirms it and links to the Tee24 app ({app_url}). The separate receipt and the
-- "door access is active" email and text are no longer sent at signup (services/billing.service.ts).
--
-- System templates are copied into "MessageTemplate" the first time they are used, and
-- the copy is what gets sent, so the copies are rewritten here. Only copies that still
-- hold the previous default are touched, so wording edited in Admin -> Messaging is left
-- as it is. {receipt} and {app_url} are filled in by the code, which ships with this migration.
-- (lib/signup-email-templates.test.ts checks this text matches the code default.)

-- Welcome email: the wording, now with the receipt.
UPDATE "MessageTemplate"
SET "body" = 'Hi {first_name},<br><br>Welcome to {location_name}! <strong>{plan_name}</strong> is confirmed and you''re all set. Here is everything you need to get started.{receipt}<div style="font-size:17px;font-weight:700;margin:26px 0 6px;">Next step: download the Tee24 app</div>It is your door key. Sign in with your mobile number (we text you a code, so there is no password) and unlock the door from your phone, 24/7.<br><br>{app_download}<div style="font-size:17px;font-weight:700;margin:26px 0 6px;">What you can do in the app</div><div style="margin-top:14px;">{app_tour}</div><div style="font-size:17px;font-weight:700;margin:26px 0 6px;">Book a bay</div>Reserve a simulator in the app, or book online any time.<br><br><a href="{booking_url}" style="display:inline-block;background:#16a34a;color:#ffffff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:600;margin:0 8px 8px 0;">Book a bay</a><div style="font-size:17px;font-weight:700;margin:26px 0 6px;">Your account</div>Sign in at <a href="{portal_url}">{portal_url}</a> with your mobile number to manage your membership, update your card on file and find your signed waiver.<br><br>Your referral code is <strong>{referral_code}</strong> — share it with friends.<br><br>See you on the sim!', "updatedAt" = CURRENT_TIMESTAMP
WHERE "category" = 'SYSTEM' AND "eventKey" = 'member.welcome' AND "channel" = 'EMAIL'
  AND "body" = 'Hi {first_name},<br><br>Welcome to {location_name}! <strong>{plan_name}</strong> is all set and your account is ready. Here is everything you need to get started.<div style="font-size:17px;font-weight:700;margin:26px 0 6px;">Next step: download the Tee24 app</div>It is your door key. Sign in with your mobile number (we text you a code, so there is no password) and unlock the door from your phone, 24/7.<br><br>{app_download}<div style="font-size:17px;font-weight:700;margin:26px 0 6px;">What you can do in the app</div><div style="margin-top:14px;">{app_tour}</div><div style="font-size:17px;font-weight:700;margin:26px 0 6px;">Book a bay</div>Reserve a simulator in the app, or book online any time.<br><br><a href="{booking_url}" style="display:inline-block;background:#16a34a;color:#ffffff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:600;margin:0 8px 8px 0;">Book a bay</a><div style="font-size:17px;font-weight:700;margin:26px 0 6px;">Your account</div>Sign in at <a href="{portal_url}">{portal_url}</a> with your mobile number to manage your membership, update your card on file and find your signed waiver.<br><br>Your referral code is <strong>{referral_code}</strong> — share it with friends.<br><br>See you on the sim!';

-- Welcome email: the subject line.
UPDATE "MessageTemplate"
SET "subject" = 'Welcome to {location_name}! {plan_name} is confirmed', "updatedAt" = CURRENT_TIMESTAMP
WHERE "category" = 'SYSTEM' AND "eventKey" = 'member.welcome' AND "channel" = 'EMAIL'
  AND "subject" = 'Welcome to {location_name}, {first_name}!';

-- Welcome text: confirms the purchase and links to the app.
UPDATE "MessageTemplate"
SET "body" = 'Welcome to {location_name}, {first_name}! {plan_name} is confirmed. Download the Tee24 app, it''s your door key: {app_url}', "updatedAt" = CURRENT_TIMESTAMP
WHERE "category" = 'SYSTEM' AND "eventKey" = 'member.welcome' AND "channel" = 'SMS'
  AND "body" = 'Welcome to {location_name}, {first_name}! The Tee24 app is your door key — sign in with this number. Manage your account: {portal_url}';
