// Turning marketing email off (or back on) from the link in an email. No login involved.
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { consentPatch } from "@/lib/message-consent";

/**
 * Applies to every record that shares the address, so someone who is on file twice (a guest who later
 * joined, a member at both clubs) is not emailed through the other record.
 */
export async function setEmailMarketing(memberId: string, optIn: boolean): Promise<{ ok: boolean; changed: number }> {
  const prisma = getPrisma();
  const member = await prisma.member.findUnique({ where: { id: memberId }, select: { id: true, email: true, organizationId: true } });
  if (!member) return { ok: false, changed: 0 };
  const email = (member.email ?? "").trim();
  const where = email
    ? { organizationId: member.organizationId, OR: [{ id: member.id }, { email: { equals: email, mode: "insensitive" as const } }] }
    : { id: member.id };
  const targets = await prisma.member.findMany({ where: { ...where, optInEmailMarketing: !optIn }, select: { id: true } });
  if (targets.length) {
    await prisma.member.updateMany({ where: { id: { in: targets.map((t) => t.id) } }, data: consentPatch("EMAIL", optIn, "email_link", new Date()) });
    for (const t of targets) {
      void audit({
        organizationId: member.organizationId,
        actorRole: "MEMBER",
        actorId: member.id,
        action: "member.update",
        entityType: "Member",
        entityId: t.id,
        before: { optInEmailMarketing: !optIn },
        after: { optInEmailMarketing: optIn },
        metadata: { via: "email-link", note: optIn ? "Turned marketing email back on from the link in an email" : "Unsubscribed from the link in an email" },
      });
    }
  }
  return { ok: true, changed: targets.length };
}
