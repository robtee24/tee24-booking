// Build + email a portal magic link for a member (mirrors app/api/portal/auth/magic/route.ts).
import { getPrisma } from "@/lib/db";
import { sendEmail, sendSMS, type SendOutcome } from "@/lib/notify";
import { describeSmsError } from "@/lib/sms-errors";
import { buildMagicLink } from "@/lib/magic-link";

export { buildMagicLink };

export async function sendAccessLink(memberId: string, _req?: Request, opts: { channel?: "EMAIL" | "SMS" } = {}) {
  const prisma = getPrisma();
  const member = await prisma.member.findUnique({ where: { id: memberId }, select: { id: true, email: true, phone: true, firstName: true, locationId: true } });
  if (!member) throw new Error("Member not found");
  const link = await buildMagicLink(member.id);
  const channel = opts.channel ?? "EMAIL";
  let outcome: SendOutcome;
  if (channel === "SMS") {
    if (!member.phone) throw new Error("Member has no phone number");
    outcome = await sendSMS({ to: member.phone, text: `Hi ${member.firstName}, here's your Tee24 account sign-in link (expires in 15 min): ${link}`, ledger: false });
  } else {
    if (!member.email) throw new Error("Member has no email address");
    outcome = await sendEmail({
      to: member.email,
      subject: "Your Tee24 account access",
      ledger: false,
      html: `
<div style="font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text',Helvetica,sans-serif;padding:24px;color:#0f172a;max-width:560px;margin:auto;">
  <h1 style="font-size:20px;margin:0 0 16px;">Welcome, ${escapeHtml(member.firstName)}</h1>
  <p style="margin:0 0 16px;color:#475569;">Use the button below to sign in to your member account. This link expires in 15 minutes — you can always request a new one from the portal login page.</p>
  <a href="${link}" style="display:inline-block;background:#16a34a;color:#fff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:600;">Sign in to my account</a>
  <p style="margin-top:16px;font-size:12px;color:#94a3b8;">If the button doesn't work, copy this link: ${link}</p>
</div>`,
    });
  }
  // Logged either way, with the provider's id so delivery can be followed, and its reason when it was refused.
  await prisma.message.create({
    data: {
      memberId: member.id,
      channel,
      direction: "OUTBOUND",
      status: outcome.ok ? "SENT" : "FAILED",
      category: "TRANSACTIONAL",
      subject: channel === "EMAIL" ? "Your Tee24 account access" : null,
      body: outcome.ok ? `Account access link sent (${channel.toLowerCase()}).` : `Account access link (${channel.toLowerCase()}) — not sent.`,
      toAddress: channel === "EMAIL" ? member.email : member.phone,
      providerId: outcome.providerId,
      providerError: outcome.error,
    },
  }).catch(() => undefined);
  if (!outcome.ok) throw new Error(channel === "SMS" ? describeSmsError(outcome.error) : outcome.error ?? "The email could not be sent.");
  await prisma.member.update({ where: { id: member.id }, data: { magicLinkLastSentAt: new Date() } });
  return { channel };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}
