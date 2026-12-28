// lib/system-templates.ts
//
// Catalog of member-facing "system messages": one entry per MemberEventKind
// that should produce an email and/or SMS to the member. Defaults live here;
// the org's overrides are persisted as MessageTemplate rows with
// `category: "SYSTEM"` + `eventKey` (lazily seeded from this catalog by
// services/system-messages.service.ts).
//
// Merge fields use single braces: {first_name}. See SYSTEM_MERGE_FIELDS.
// Double-brace {{firstName}} (legacy marketing style) is also accepted by the
// renderer in services/system-messages.service.ts.
import type { MemberEventKind } from "./events";

export type SystemTemplateGroup = "Members" | "Memberships" | "Payments" | "Documents" | "Attendance" | "Sales";

export type SystemTemplateDef = {
  eventKey: MemberEventKind;
  group: SystemTemplateGroup;
  label: string;
  description: string;
  email: { subject: string; body: string; defaultOn: boolean };
  sms: { body: string; defaultOn: boolean };
};

export const SYSTEM_MERGE_FIELDS: { key: string; label: string }[] = [
  { key: "first_name", label: "First name" },
  { key: "last_name", label: "Last name" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "plan_name", label: "Plan name" },
  { key: "amount", label: "Amount (e.g. $49.00)" },
  { key: "due_date", label: "Due / effective date" },
  { key: "invoice_url", label: "Invoice link" },
  { key: "portal_url", label: "Member portal link" },
  { key: "booking_url", label: "Book-a-bay link for the member's club" },
  { key: "app_download", label: "App Store and Google Play buttons (email only)" },
  { key: "app_tour", label: "Screenshots of the Tee24 app with captions (email only)" },
  { key: "app_url", label: "Link that opens the Tee24 app's store page for the phone it is tapped on (for texts)" },
  { key: "receipt", label: "Receipt for the signup payment: what was bought and the total (welcome email only)" },
  { key: "location_name", label: "Location name" },
  { key: "holder_name", label: "The account holder who added them (family setup text)" },
  { key: "setup_url", label: "Link to finish setting up (family setup text)" },
  { key: "sign_url", label: "Document signing link" },
  { key: "document_name", label: "Document name" },
  { key: "card_last4", label: "Card last 4" },
  { key: "referral_code", label: "Referral code" },
  { key: "sale_total", label: "Sale total" },
  { key: "previous_plan", label: "Previous plan (plan changes)" },
  { key: "new_price", label: "New per-period price (plan changes)" },
  { key: "change_summary", label: "Plan-change summary sentence" },
  { key: "freeze_start", label: "Freeze start date" },
  { key: "reason", label: "Reason (door access on/off)" },
  { key: "time_of_day", label: "When it happened: this morning, this afternoon or this evening" },
  { key: "visits_limit", label: "Visits allowed per period (limited plans)" },
  { key: "period_label", label: "Current visit period, e.g. Oct 17 – Nov 16" },
  { key: "next_visit_date", label: "Date the next visit period starts" },
];

const portal = "{portal_url}";

/** Where members download the Tee24 app (the app is their door key). */
export const TEE24_APP_STORE_URL = "https://apps.apple.com/us/app/tee24/id6828536967";
export const TEE24_GOOGLE_PLAY_URL = "https://play.google.com/store/apps/details?id=golf.tee24.members";

/** The store page for whoever is asking: Google Play on an Android phone, otherwise the App Store. */
export function appStoreUrlFor(userAgent: string | null | undefined): string {
  return /android/i.test(userAgent ?? "") ? TEE24_GOOGLE_PLAY_URL : TEE24_APP_STORE_URL;
}

const appDownloadLinks = `iPhone: <a href="${TEE24_APP_STORE_URL}"><strong>Download on the App Store</strong></a><br>Android: <a href="${TEE24_GOOGLE_PLAY_URL}"><strong>Get it on Google Play</strong></a>`;

/**
 * Screenshots of the Tee24 app (the ones on its App Store page), served from
 * public/email/ on the booking site. An email is opened long after it is sent,
 * so these files keep their names: replace the picture, not the path.
 */
export const EMAIL_IMAGE_BASE = "https://reservations.tee24.golf/email";

const APP_TOUR: { image: string; alt: string; title: string; text: string }[] = [
  { image: "app-unlock.jpg", alt: "The Unlock screen in the Tee24 app", title: "Unlock the door", text: "Tap Unlock when you're at the entrance, any hour of the day." },
  { image: "app-book.jpg", alt: "The Book a bay screen in the Tee24 app", title: "Book a bay", text: "Reserve a simulator and see your upcoming reservations." },
  { image: "app-improve.jpg", alt: "The Improve screen in the Tee24 app", title: "Improve your game", text: "Build a practice plan, analyze a swing video and bring in your GSPro shots." },
  { image: "app-membership.jpg", alt: "The Settings screen in the Tee24 app", title: "Manage your membership", text: "See your plan and visits, your card on file and your notifications." },
];

const pill = (href: string, label: string, background: string) =>
  `<a href="${href}" style="display:inline-block;background:${background};color:#ffffff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:600;margin:0 8px 8px 0;">${label}</a>`;

const tourCell = (s: (typeof APP_TOUR)[number]) =>
  `<td width="50%" valign="top" align="center" style="padding:0 8px 22px;">` +
  `<img src="${EMAIL_IMAGE_BASE}/${s.image}" alt="${s.alt}" width="220" style="display:block;width:100%;max-width:220px;height:auto;margin:0 auto;border-radius:18px;">` +
  `<div style="font-weight:700;margin-top:10px;">${s.title}</div>` +
  `<div style="font-size:13px;line-height:1.45;color:#475569;">${s.text}</div>` +
  `</td>`;

/**
 * Ready-made pieces of an email, dropped in with a merge field like any other
 * ({app_download}, {app_tour}). They keep the stored wording short enough to
 * edit in Admin → Messaging, and a new screenshot or store link changes here
 * without rewriting the copies in the database. Email only: in a text message
 * they come out empty.
 */
export const EMAIL_BLOCKS: Record<string, string> = {
  app_download: pill(TEE24_APP_STORE_URL, "Download on the App Store", "#0f172a") + pill(TEE24_GOOGLE_PLAY_URL, "Get it on Google Play", "#0f172a"),
  app_tour:
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">` +
    `<tr>${tourCell(APP_TOUR[0])}${tourCell(APP_TOUR[1])}</tr>` +
    `<tr>${tourCell(APP_TOUR[2])}${tourCell(APP_TOUR[3])}</tr>` +
    `</table>`,
};

const heading = (text: string) => `<div style="font-size:17px;font-weight:700;margin:26px 0 6px;">${text}</div>`;

/**
 * Email blocks that differ from one message to the next, so the sender builds
 * them and hands them to renderSystemTemplate. Like EMAIL_BLOCKS they are our
 * own markup and email only; a message without one gets nothing in its place.
 */
export const PER_MESSAGE_EMAIL_BLOCKS: readonly string[] = ["receipt"];

export type ReceiptBlockInput = {
  invoiceNumber: number | string;
  /** e.g. "Dec 15, 2026", already in the club's timezone. */
  paidOn?: string | null;
  /** e.g. "VISA •••• 4242". */
  paidWith?: string | null;
  lines: { description: string; quantity?: number; totalCents: number }[];
  discountCents?: number;
  taxCents?: number;
  surchargeCents?: number;
  totalCents: number;
  currency?: string;
};

const receiptMoney = (cents: number, currency = "USD") => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
const receiptRow = (label: string, amount: string, style = "color:#334155;") =>
  `<tr><td style="padding:6px 0;${style}">${label}</td><td align="right" style="padding:6px 0;text-align:right;${style}">${amount}</td></tr>`;

/**
 * The {receipt} block of the welcome email: the invoice a new member just paid,
 * so one email both confirms the membership and is their receipt. Built per
 * message from the invoice (services/billing.service.ts); everything a person
 * typed is escaped here.
 */
export function receiptBlockHtml(r: ReceiptBlockInput): string {
  const cur = r.currency ?? "USD";
  const paid = [`Invoice #${escapeHtml(String(r.invoiceNumber))}`, [r.paidOn ? `Paid ${escapeHtml(r.paidOn)}` : "Paid", r.paidWith ? `with ${escapeHtml(r.paidWith)}` : ""].filter(Boolean).join(" ")].join(" · ");
  const rows = [
    ...r.lines.map((l) => receiptRow(`${escapeHtml(l.description)}${(l.quantity ?? 1) > 1 ? ` × ${l.quantity}` : ""}`, receiptMoney(l.totalCents, cur))),
    (r.discountCents ?? 0) > 0 ? receiptRow("Discount", `−${receiptMoney(r.discountCents!, cur)}`, "color:#16a34a;") : "",
    (r.taxCents ?? 0) > 0 ? receiptRow("Tax", receiptMoney(r.taxCents!, cur), "color:#64748b;") : "",
    (r.surchargeCents ?? 0) > 0 ? receiptRow("Card surcharge", receiptMoney(r.surchargeCents!, cur), "color:#64748b;") : "",
  ].join("");
  return (
    heading("Your receipt") +
    `<div style="font-size:13px;color:#475569;margin-bottom:6px;">${paid}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;font-size:14px;">${rows}` +
    `<tr><td style="padding:10px 0;border-top:1px solid #e2e8f0;font-weight:600;">Total paid</td><td align="right" style="padding:10px 0;border-top:1px solid #e2e8f0;text-align:right;font-weight:600;">${receiptMoney(r.totalCents, cur)}</td></tr>` +
    `</table>`
  );
}

// What both "you're in" emails share: the app with its screenshots, where to book, where to sign in.
const appTour = `${heading("What you can do in the app")}<div style="margin-top:14px;">{app_tour}</div>`;
const bookAndAccount =
  `${heading("Book a bay")}Reserve a simulator in the app, or book online any time.<br><br>${pill("{booking_url}", "Book a bay", "#16a34a")}` +
  `${heading("Your account")}Sign in at <a href="${portal}">${portal}</a> with your mobile number to manage your membership, update your card on file and find your signed waiver.`;

// A new member gets one email and one text when their signup payment goes through:
// this welcome, which confirms what they bought, carries the receipt and sends them
// to the app. Exported because templates are copied into the database the first time
// they are used, and the copy is what gets sent: the migration
// 20261216040000_signup_one_email_one_text rewrites those copies with exactly this
// wording (lib/signup-email-templates.test.ts keeps them in step).
export const MEMBER_WELCOME_EMAIL_SUBJECT = "Welcome to {location_name}! {plan_name} is confirmed";
export const MEMBER_WELCOME_EMAIL_BODY =
  `Hi {first_name},<br><br>Welcome to {location_name}! <strong>{plan_name}</strong> is confirmed and you're all set. Here is everything you need to get started.` +
  `{receipt}` +
  `${heading("Next step: download the Tee24 app")}It is your door key. Sign in with your mobile number (we text you a code, so there is no password) and unlock the door from your phone, 24/7.<br><br>{app_download}` +
  appTour +
  bookAndAccount +
  `<br><br>Your referral code is <strong>{referral_code}</strong> — share it with friends.<br><br>See you on the sim!`;
// Plain characters only, so it stays a short standard text: {app_url} is one link
// that opens the right store on an iPhone or an Android phone (app/app/route.ts).
export const MEMBER_WELCOME_SMS_BODY = `Welcome to {location_name}, {first_name}! {plan_name} is confirmed. Download the Tee24 app, it's your door key: {app_url}`;
// Staff can also send the welcome to someone who has no plan yet (a record made in
// Admin before a membership is added). It names this instead, so it still reads as a sentence.
export const WELCOME_WITHOUT_PLAN = "Your account";
export const ACCESS_ENABLED_EMAIL_BODY =
  `Hi {first_name},<br><br>Your 24/7 door access at {location_name} is active ({reason}). <strong>The Tee24 app is your door key.</strong> Open the app when you're at the door and tap Unlock.` +
  `${heading("Get the Tee24 app")}Don't have the app yet? Download it and sign in with your mobile number. We text you a code, so there is no password.<br><br>{app_download}` +
  appTour +
  bookAndAccount +
  `<br><br>Questions? Reply to this email and we'll help.`;
export const MEMBER_SIGNUP_EMAIL_BODY = `Hi {first_name},<br><br>Thanks for signing up at {location_name}. <strong>Next step: download the Tee24 app.</strong> It is your door key. Sign in with your mobile number (no password) to unlock the door from your phone.<br><br>${appDownloadLinks}<br><br>We'll send your welcome details shortly.<br><br>Portal: <a href="${portal}">${portal}</a>`;

export const SYSTEM_TEMPLATES: SystemTemplateDef[] = [
  // ── Members ──────────────────────────────────────────────────────────────
  {
    eventKey: "member.welcome",
    group: "Members",
    label: "Welcome / account access",
    description: "The one email and one text a new member gets when their signup payment goes through. The email confirms what they bought, carries the receipt and gets them started: download the Tee24 app (store buttons and screenshots of the app), the booking link, their account link and referral code. The text confirms it and links to the app.",
    email: {
      defaultOn: true,
      subject: MEMBER_WELCOME_EMAIL_SUBJECT,
      body: MEMBER_WELCOME_EMAIL_BODY,
    },
    sms: { defaultOn: true, body: MEMBER_WELCOME_SMS_BODY },
  },
  {
    eventKey: "member.signup",
    group: "Members",
    label: "Signup received",
    description: "Confirmation right after a public signup form is completed.",
    email: {
      defaultOn: false,
      subject: "We got your signup, {first_name}",
      body: MEMBER_SIGNUP_EMAIL_BODY,
    },
    sms: { defaultOn: false, body: `Thanks for signing up at {location_name}, {first_name}! Welcome details are on the way.` },
  },
  {
    eventKey: "member.birthday",
    group: "Members",
    label: "Birthday",
    description: "Sent on the member's birthday.",
    email: { defaultOn: true, subject: "Happy birthday, {first_name}! 🎉", body: `Happy birthday from all of us at {location_name}, {first_name}! Come celebrate with a round on the sim.` },
    sms: { defaultOn: true, body: `Happy birthday {first_name}! 🎉 From your friends at {location_name}.` },
  },

  {
    eventKey: "family.setup-invite",
    group: "Members",
    label: "Family member: finish setting up",
    description: "The text a family member gets when a team member adds them to someone's account with only their mobile number. It links to the clubhouse, where they sign in with that number, fill in their details and sign the waiver. Their membership starts once they have. The email is off: there is no address on file for them yet.",
    email: {
      defaultOn: false,
      subject: "Finish setting up your {location_name} membership",
      body: `{holder_name} added you to their membership at {location_name} ({plan_name}).<br><br>To activate it, sign in with your mobile number and fill in your details: <a href="{setup_url}">{setup_url}</a>`,
    },
    sms: { defaultOn: true, body: `{holder_name} added you to their {location_name} membership ({plan_name}). To activate it, sign in with this mobile number and fill in your details: {setup_url}` },
  },

  // ── Memberships ──────────────────────────────────────────────────────────
  {
    eventKey: "membership.activated",
    group: "Memberships",
    label: "Membership activated",
    description: "A new membership started. Off by default — the welcome email already covers this at signup.",
    email: { defaultOn: false, subject: "{plan_name} is now active", body: `Hi {first_name},<br><br>Your <strong>{plan_name}</strong> membership at {location_name} is now active.<br><br>Manage it any time: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: false, body: `Hi {first_name}, your {plan_name} membership at {location_name} is now active. ${portal}` },
  },
  {
    eventKey: "membership.renewed",
    group: "Memberships",
    label: "Membership renewed",
    description: "Recurring membership renewed for another period.",
    email: { defaultOn: false, subject: "Your {plan_name} membership renewed", body: `Hi {first_name},<br><br>Your {plan_name} membership renewed. Next billing date: {due_date}.<br><br><a href="${portal}">Manage membership</a>` },
    sms: { defaultOn: false, body: `Your {plan_name} membership renewed. Next billing: {due_date}.` },
  },
  {
    eventKey: "membership.cancel-scheduled",
    group: "Memberships",
    label: "Cancellation scheduled",
    description: "Membership will end at the period end.",
    email: { defaultOn: true, subject: "Your membership cancellation is scheduled", body: `Hi {first_name},<br><br>Your {plan_name} membership is scheduled to end on <strong>{due_date}</strong>. You keep full access until then.<br><br>Changed your mind? <a href="${portal}">Undo cancellation</a>` },
    sms: { defaultOn: false, body: `Your {plan_name} membership ends {due_date}. Changed your mind? ${portal}` },
  },
  {
    eventKey: "membership.cancelled",
    group: "Memberships",
    label: "Membership cancelled",
    description: "Membership has ended.",
    email: { defaultOn: true, subject: "Your membership has ended", body: `Hi {first_name},<br><br>Your {plan_name} membership at {location_name} has ended. We'd love to have you back any time: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: false, body: `Your {plan_name} membership at {location_name} has ended. Come back any time: ${portal}` },
  },
  {
    eventKey: "membership.cancelled-nonpayment",
    group: "Memberships",
    label: "Membership ended — unpaid",
    description: "Sent when a second renewal in a row goes unpaid: the invoice is cancelled and the membership ends the day before the next renewal.",
    email: { defaultOn: true, subject: "Your {location_name} membership has ended", body: `Hi {first_name},<br><br>We weren't able to collect <strong>{amount}</strong> for your {plan_name} membership after several attempts, so the membership has ended and the unpaid invoice has been cleared — you don't owe anything.<br><br>Want back in? Rejoin any time with a new card and you'll be back on the sim the same day: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: true, body: `Hi {first_name}, we couldn't collect {amount} for your {plan_name} membership, so it has ended (nothing owed). Rejoin any time: ${portal}` },
  },
  {
    eventKey: "membership.frozen",
    group: "Memberships",
    label: "Membership frozen",
    description: "Membership placed on hold.",
    email: { defaultOn: true, subject: "Your membership is on hold", body: `Hi {first_name},<br><br>Your {plan_name} membership is frozen until <strong>{due_date}</strong>. Door access pauses during the freeze.<br><br><a href="${portal}">Manage membership</a>` },
    sms: { defaultOn: false, body: `Your {plan_name} membership is frozen until {due_date}.` },
  },
  {
    eventKey: "membership.resumed",
    group: "Memberships",
    label: "Membership resumed",
    description: "Freeze ended; access restored.",
    email: { defaultOn: true, subject: "Welcome back — your membership is active again", body: `Hi {first_name},<br><br>Your {plan_name} membership is active again and door access is restored. See you soon!` },
    sms: { defaultOn: false, body: `Your {plan_name} membership is active again. Welcome back!` },
  },
  {
    eventKey: "membership.freeze-scheduled",
    group: "Memberships",
    label: "Freeze scheduled",
    description: "A future freeze was booked; billing and access pause on the start date.",
    email: { defaultOn: true, subject: "Your membership freeze is scheduled", body: `Hi {first_name},<br><br>Your {plan_name} membership will be frozen starting <strong>{freeze_start}</strong> and resumes on <strong>{due_date}</strong>. Billing and door access pause for that window.<br><br>Need to change it? Reply to this email or visit <a href="${portal}">${portal}</a>.` },
    sms: { defaultOn: false, body: `Your {plan_name} membership freezes {freeze_start} and resumes {due_date}. Questions? ${portal}` },
  },
  {
    eventKey: "membership.plan-changed",
    group: "Memberships",
    label: "Plan changed / upgraded",
    description: "An upgrade, downgrade or guest add-on took effect. {amount} is any prorated charge made today.",
    email: { defaultOn: true, subject: "Your membership is now {plan_name}", body: `Hi {first_name},<br><br>Your membership has been changed from <strong>{previous_plan}</strong> to <strong>{plan_name}</strong>.<br><br>{change_summary}<br><br>Going forward you'll be billed <strong>{new_price}</strong> starting {due_date}.<br><br>Manage your membership: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: true, body: `Your membership is now {plan_name}. {change_summary} Next bill: {new_price} on {due_date}. ${portal}` },
  },
  {
    eventKey: "membership.downgrade-scheduled",
    group: "Memberships",
    label: "Change scheduled for next renewal",
    description: "A downgrade (or guest removal) was queued; it takes effect at the next renewal.",
    email: { defaultOn: true, subject: "Your membership change is scheduled", body: `Hi {first_name},<br><br>We've scheduled your switch from <strong>{previous_plan}</strong> to <strong>{plan_name}</strong>. You keep your current plan through <strong>{due_date}</strong>; the new plan and price (<strong>{new_price}</strong>) start then. Nothing is charged today.<br><br>Changed your mind? You can cancel the scheduled change any time: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: true, body: `Your switch to {plan_name} ({new_price}) starts {due_date}. Nothing is charged today. Change your mind: ${portal}` },
  },
  {
    eventKey: "membership.expiring",
    group: "Memberships",
    label: "Membership expiring soon",
    description: "Fixed-term membership ending soon.",
    email: { defaultOn: true, subject: "Your membership expires {due_date}", body: `Hi {first_name},<br><br>Your {plan_name} membership expires on <strong>{due_date}</strong>. Renew to keep your access: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: true, body: `Heads up {first_name}: your {plan_name} membership expires {due_date}. Renew: ${portal}` },
  },
  {
    eventKey: "membership.expired",
    group: "Memberships",
    label: "Membership expired",
    description: "Fixed-term membership has expired.",
    email: { defaultOn: true, subject: "Your membership has expired", body: `Hi {first_name},<br><br>Your {plan_name} membership expired on {due_date}. Rejoin any time: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: false, body: `Your {plan_name} membership expired {due_date}. Rejoin: ${portal}` },
  },
  {
    eventKey: "trial.started",
    group: "Memberships",
    label: "Trial started",
    description: "Trial membership began.",
    email: { defaultOn: true, subject: "Your trial at {location_name} has started", body: `Hi {first_name},<br><br>Your trial is live through <strong>{due_date}</strong>. Book a bay and try it out: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: true, body: `Your trial at {location_name} is live through {due_date}. Book a bay: ${portal}` },
  },
  {
    eventKey: "trial.expired",
    group: "Memberships",
    label: "Trial expired",
    description: "Trial ended without conversion.",
    email: { defaultOn: true, subject: "Your trial has ended — keep playing?", body: `Hi {first_name},<br><br>Your trial at {location_name} ended on {due_date}. Join as a member to keep your access: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: false, body: `Your trial at {location_name} has ended. Join as a member: ${portal}` },
  },

  // ── Payments ─────────────────────────────────────────────────────────────
  {
    eventKey: "payment.succeeded",
    group: "Payments",
    label: "Payment receipt",
    description: "Short confirmation after a successful charge. Off by default — the itemized receipt (invoice lines, card used) is always sent separately.",
    email: { defaultOn: false, subject: "Receipt: {amount} to {location_name}", body: `Hi {first_name},<br><br>We received your payment of <strong>{amount}</strong> for {plan_name}.<br><br>View invoice: <a href="{invoice_url}">{invoice_url}</a>` },
    sms: { defaultOn: false, body: `Payment received: {amount} for {plan_name}. Thanks, {first_name}!` },
  },
  {
    eventKey: "payment.failed",
    group: "Payments",
    label: "Payment failed",
    description: "A payment was declined, or fell due with no card to charge. Sent once per invoice, the first time it fails: it tells the member their door access has been removed, that the card will be retried, and where to update the card or cancel. The retries that follow send nothing.",
    email: { defaultOn: true, subject: "Action needed: your payment of {amount} failed", body: `Hi {first_name},<br><br>Your payment of <strong>{amount}</strong> didn't go through {time_of_day}, so your door access is off until it is paid.<br><br>We will retry your card over the next few weeks, and door access comes back as soon as a payment goes through. To sort it out sooner, update your card here: <a href="${portal}/billing">${portal}/billing</a><br><br>If you would rather not continue, you can cancel your membership here: <a href="${portal}/membership">${portal}/membership</a>` },
    sms: { defaultOn: true, body: `Hi {first_name}, your Tee24 payment failed {time_of_day} and your door access has been removed. We will retry your card, and your access comes back as soon as a payment goes through. Update your card: ${portal}/billing Or cancel your membership: ${portal}/membership` },
  },
  {
    eventKey: "payment.overdue",
    group: "Payments",
    label: "Payment overdue",
    description: "Sent after the last automatic retry fails, with the pay link and any late fee. Email only: the member was texted when the payment first failed.",
    email: { defaultOn: true, subject: "Your {location_name} invoice is overdue", body: `Hi {first_name},<br><br>Your invoice for <strong>{amount}</strong> was due {due_date} and is still unpaid.<br><br>Pay now: <a href="{invoice_url}">{invoice_url}</a>` },
    sms: { defaultOn: true, body: `Reminder: your {amount} invoice to {location_name} is overdue. Pay now: {invoice_url}` },
  },
  {
    eventKey: "payment.upcoming",
    group: "Payments",
    label: "Upcoming charge reminder",
    description: "Sent a few days before a scheduled charge.",
    email: { defaultOn: false, subject: "Upcoming charge: {amount} on {due_date}", body: `Hi {first_name},<br><br>Heads up — your {plan_name} membership will be charged <strong>{amount}</strong> on {due_date}.<br><br><a href="${portal}">Manage payment method</a>` },
    sms: { defaultOn: false, body: `Heads up: {amount} for {plan_name} will be charged on {due_date}.` },
  },
  {
    eventKey: "payment.refunded",
    group: "Payments",
    label: "Refund issued",
    description: "A refund was processed.",
    email: { defaultOn: true, subject: "Refund of {amount} issued", body: `Hi {first_name},<br><br>We've refunded <strong>{amount}</strong> to your card ending {card_last4}. It may take 5–10 business days to appear.` },
    sms: { defaultOn: false, body: `A refund of {amount} has been issued to your card ending {card_last4}.` },
  },
  {
    eventKey: "card.expiring",
    group: "Payments",
    label: "Card expiring soon",
    description: "Payment method expires this month.",
    email: { defaultOn: true, subject: "Your card ending {card_last4} expires soon", body: `Hi {first_name},<br><br>The card ending <strong>{card_last4}</strong> on your {location_name} account expires soon. Add a new card to avoid a missed payment: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: false, body: `Your card ending {card_last4} expires soon. Update it: ${portal}` },
  },
  {
    eventKey: "card.expired",
    group: "Payments",
    label: "Card expired",
    description: "Payment method has expired.",
    email: { defaultOn: true, subject: "Your card on file has expired", body: `Hi {first_name},<br><br>The card ending <strong>{card_last4}</strong> has expired. Please add a new payment method: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: true, body: `Your card ending {card_last4} has expired. Add a new card: ${portal}` },
  },

  // ── Documents ────────────────────────────────────────────────────────────
  {
    eventKey: "document.assigned",
    group: "Documents",
    label: "Document to sign",
    description: "A waiver/agreement was assigned.",
    email: { defaultOn: true, subject: "Please sign: {document_name}", body: `Hi {first_name},<br><br>{location_name} needs your signature on <strong>{document_name}</strong>.<br><br>Sign now: <a href="{sign_url}">{sign_url}</a>` },
    sms: { defaultOn: true, body: `{location_name} needs your signature on {document_name}: {sign_url}` },
  },
  {
    eventKey: "document.signed",
    group: "Documents",
    label: "Document signed (copy)",
    description: "Confirmation with a link to the signed copy.",
    email: { defaultOn: true, subject: "Signed: {document_name}", body: `Hi {first_name},<br><br>Thanks — <strong>{document_name}</strong> is signed. Your copy is available in the portal: <a href="${portal}">${portal}</a>` },
    sms: { defaultOn: false, body: `Thanks {first_name} — {document_name} is signed. Copy: ${portal}` },
  },
  {
    eventKey: "document.expired",
    group: "Documents",
    label: "Document expired",
    description: "A signed document (e.g. annual waiver) has expired and needs re-signing.",
    email: { defaultOn: true, subject: "Please re-sign: {document_name}", body: `Hi {first_name},<br><br>Your signed <strong>{document_name}</strong> has expired. Please sign the current version: <a href="{sign_url}">{sign_url}</a>` },
    sms: { defaultOn: false, body: `Your {document_name} has expired. Re-sign here: {sign_url}` },
  },

  // ── Attendance ───────────────────────────────────────────────────────────
  {
    eventKey: "visit.checked-in",
    group: "Attendance",
    label: "Check-in confirmation",
    description: "Optional ping each time a member checks in. Off by default.",
    email: { defaultOn: false, subject: "Checked in at {location_name}", body: `Hi {first_name}, you're checked in at {location_name}. Enjoy your session!` },
    sms: { defaultOn: false, body: `Checked in at {location_name}. Enjoy, {first_name}!` },
  },
  {
    eventKey: "visit.quota-reached",
    group: "Attendance",
    label: "Visit limit reached",
    description: "Limited plans (e.g. 3 visits/month): sent once per period when the member uses their last allowed visit. Tells them when the next visit opens up.",
    email: { defaultOn: true, subject: "You've used your {visits_limit} visits for this period", body: `Hi {first_name},<br><br>Today was visit {visits_limit} of {visits_limit} on your <strong>{plan_name}</strong> membership for {period_label}. Your next visit opens up on <strong>{next_visit_date}</strong>.<br><br>Want to come more often? Upgrade to unlimited any time in the Tee24 app or at <a href="${portal}">${portal}</a>.` },
    sms: { defaultOn: true, body: `Tee24: that was visit {visits_limit} of {visits_limit} on your {plan_name} ({period_label}). Your next visit opens {next_visit_date}. Upgrade to unlimited any time in the Tee24 app.` },
  },
  {
    eventKey: "access.enabled",
    group: "Attendance",
    label: "Door access turned on",
    description: "Sent when 24/7 door access is turned on or restored, for example after an overdue payment is made or a freeze ends. Not sent at signup: the welcome email and text already cover it. The app is their door key: store buttons, screenshots of the app, the booking link and their account link.",
    email: { defaultOn: true, subject: "Your door access is active", body: ACCESS_ENABLED_EMAIL_BODY },
    sms: { defaultOn: true, body: `Your door access at {location_name} is active. The Tee24 app is your door key: open it at the door and tap Unlock.` },
  },
  {
    eventKey: "access.disabled",
    group: "Attendance",
    label: "Door access turned off",
    description: "Sent when door access is revoked (cancellation, freeze, staff action). After a failed payment it goes to family members on the plan only: the person who pays gets Payment failed, which already says so.",
    email: { defaultOn: true, subject: "Your door access has been turned off", body: `Hi {first_name},<br><br>Your door access at {location_name} has been turned off. Reason: <strong>{reason}</strong>.<br><br>If this is unexpected, reply to this email or visit <a href="${portal}">${portal}</a> to review your account.` },
    sms: { defaultOn: true, body: `Your door access at {location_name} is now off ({reason}). Questions? ${portal}` },
  },

  // ── Sales ────────────────────────────────────────────────────────────────
  {
    eventKey: "sale.completed",
    group: "Sales",
    label: "Sale receipt",
    description: "Receipt for POS / day-pass / product sales.",
    email: { defaultOn: true, subject: "Your receipt from {location_name}", body: `Hi {first_name},<br><br>Thanks for your purchase at {location_name}. Total: <strong>{sale_total}</strong>.<br><br>View receipt: <a href="{invoice_url}">{invoice_url}</a>` },
    sms: { defaultOn: false, body: `Thanks for your purchase at {location_name}! Total {sale_total}. Receipt: {invoice_url}` },
  },
];

export const SYSTEM_TEMPLATE_GROUPS: SystemTemplateGroup[] = ["Members", "Memberships", "Payments", "Documents", "Attendance", "Sales"];

export function systemTemplateFor(eventKey: string): SystemTemplateDef | undefined {
  return SYSTEM_TEMPLATES.find((t) => t.eventKey === eventKey);
}

/** Event kinds that never produce a member-facing message (internal only). */
export const NON_MEMBER_FACING_EVENTS: MemberEventKind[] = ["member.created", "lead.created"];

/**
 * Render single-brace {field} and double-brace {{field}} merge fields.
 * Unknown fields render as empty strings. Also accepts camelCase aliases
 * (firstName → first_name).
 */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

/**
 * @param opts.html  Escape merged values for an HTML (email) body. Member-entered
 *                   fields such as names are untrusted; without this a name like
 *                   `<img src=x onerror=…>` would be injected into every email
 *                   that mentions it. Leave off for SMS / plain text.
 * @param opts.blocks  Markup built by our code for this one message, e.g. the
 *                   {receipt} of a welcome email (see PER_MESSAGE_EMAIL_BLOCKS).
 *                   Email only, and empty when the message has none.
 */
export function renderSystemTemplate(tpl: string | null | undefined, vars: Record<string, unknown>, opts?: { html?: boolean; blocks?: Record<string, string> }): string {
  if (!tpl) return "";
  const lookup = (key: string): string => {
    // Our own markup, not member data, so it goes in as written.
    if (opts?.html && Object.hasOwn(EMAIL_BLOCKS, key)) return EMAIL_BLOCKS[key];
    if (PER_MESSAGE_EMAIL_BLOCKS.includes(key)) return opts?.html && opts.blocks && Object.hasOwn(opts.blocks, key) ? opts.blocks[key] : "";
    const snake = key.replace(/([A-Z])/g, (m) => `_${m.toLowerCase()}`);
    const camel = key.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
    const v = vars[key] ?? vars[snake] ?? vars[camel];
    const s = v === null || v === undefined ? "" : String(v);
    return opts?.html ? escapeHtml(s) : s;
  };
  return tpl
    .replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, k: string) => lookup(k))
    .replace(/\{\s*([\w.]+)\s*\}/g, (_m, k: string) => lookup(k));
}

/** Sample data used by live previews + "send test to me". */
export const SAMPLE_MEMBER_VARS: Record<string, string> = {
  first_name: "Jordan",
  last_name: "Sample",
  email: "jordan@example.com",
  phone: "+15555550123",
  plan_name: "Unlimited Monthly",
  amount: "$149.00",
  due_date: "Nov 1, 2026",
  invoice_url: "https://tee24.golf/portal/invoices/INV-1001",
  portal_url: "https://tee24.golf/portal",
  booking_url: "https://reservations.tee24.golf/book/clarksville",
  location_name: "Tee24 Clarksville",
  sign_url: "https://tee24.golf/sign/abc123",
  document_name: "Member Waiver",
  card_last4: "4242",
  referral_code: "JS4K2P",
  sale_total: "$32.50",
  previous_plan: "The Noonan",
  new_price: "$125.00/month",
  change_summary: "We charged $16.13 today for the rest of your current period.",
  freeze_start: "Nov 1, 2026",
  reason: "Membership cancelled",
  time_of_day: "this morning",
  visits_limit: "3",
  period_label: "Oct 17 – Nov 16",
  next_visit_date: "Nov 17",
  app_url: "https://tee24.golf/app",
  holder_name: "Casey Sample",
  setup_url: "https://tee24.golf/portal/finish",
};

/** A sample {receipt} for live previews + "send test to me". */
export const SAMPLE_EMAIL_BLOCKS: Record<string, string> = {
  receipt: receiptBlockHtml({
    invoiceNumber: 1001,
    paidOn: "Nov 1, 2026",
    paidWith: "VISA •••• 4242",
    lines: [{ description: "Unlimited Monthly — first month", totalCents: 14900 }],
    taxCents: 894,
    totalCents: 15794,
  }),
};
