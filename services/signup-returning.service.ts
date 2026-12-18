// Past members and visitors signing up again.
//
// The sign-up form recognises them by their verified mobile number and skips
// everything already on file (name, email, birthdate, address, photo, signed
// waiver, emergency contact). The new membership goes on their existing record
// rather than a second one, so their history, cards and documents stay together.
import { getPrisma } from "@/lib/db";

/** Subscriptions that mean "this person already has a membership here". */
export const LIVE_SUBSCRIPTION_STATUSES = ["ACTIVE", "COMP", "CANCEL_SCHEDULED", "FROZEN", "FREEZE_SCHEDULED", "PENDING"];
/** Member records that may sign up again on the same record. */
const REJOINABLE_MEMBER_STATUSES = new Set(["CANCELLED", "VISITOR"]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ZIP = /^\d{5}(-\d{4})?$/;

export type OnFile = {
  name: boolean;
  email: boolean;
  dob: boolean;
  gender: boolean;
  address: boolean;
  photo: boolean;
  emergencyContact: boolean;
};

export type ReturningCard = { id: string; brand: string | null; last4: string | null };

type MemberRecord = {
  id: string;
  status: string;
  firstName: string;
  lastName: string;
  email: string | null;
  dob: Date | null;
  gender: string | null;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  photoUrl: string | null;
  updatedAt: Date;
};

export type ReturningMember = {
  member: MemberRecord;
  onFile: OnFile;
  /** Required waivers this member has already signed at the current version. */
  signedDocumentIds: string[];
  card: ReturningCard | null;
};

export type ReturningLookup =
  | { kind: "new" }
  /** The number belongs to someone with a membership here already: they sign in instead. */
  | { kind: "current" }
  | ({ kind: "returning" } & ReturningMember);

/** What a member record already has, so the form doesn't ask for it again. */
export function onFileFor(m: Omit<MemberRecord, "id" | "status" | "updatedAt">, hasEmergencyContact: boolean): OnFile {
  return {
    name: Boolean(m.firstName?.trim() && m.lastName?.trim()),
    email: Boolean(m.email && EMAIL.test(m.email.trim())),
    dob: Boolean(m.dob),
    // Older records hold "Male" / "m" rather than the form's values; any answer counts as on file.
    gender: Boolean(m.gender?.trim()),
    address: Boolean(m.addressLine1?.trim() && m.city?.trim() && m.state?.trim() && m.zip && ZIP.test(m.zip.trim())),
    photo: Boolean(m.photoUrl),
    emergencyContact: hasEmergencyContact,
  };
}

/**
 * Which of several records sharing a phone number is the person signing up.
 * Anyone with a membership (or a record that can't rejoin) wins: the number is
 * taken. Otherwise the most complete record, then the most recently used one.
 */
export function pickReturning<T extends { status: string; hasLiveSubscription: boolean; photoUrl: string | null; updatedAt: Date }>(candidates: T[]): { kind: "new" } | { kind: "current" } | { kind: "returning"; record: T } {
  if (!candidates.length) return { kind: "new" };
  if (candidates.some((c) => c.hasLiveSubscription || !REJOINABLE_MEMBER_STATUSES.has(c.status))) return { kind: "current" };
  const best = [...candidates].sort((a, b) => Number(Boolean(b.photoUrl)) - Number(Boolean(a.photoUrl)) || b.updatedAt.getTime() - a.updatedAt.getTime())[0]!;
  return { kind: "returning", record: best };
}

/** "r•••@gmail.com": enough for the member to recognise their email without showing it in full. */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email || !EMAIL.test(email.trim())) return null;
  const [user, domain] = email.trim().split("@") as [string, string];
  return `${user.slice(0, 1)}•••@${domain}`;
}

/** Every member record at this club that carries this mobile number (digits only, last ten). */
export async function memberIdsForPhone(locationId: string, digits: string): Promise<string[]> {
  const prisma = getPrisma();
  // Phones are stored however they were entered ("(502) 555-0142", "+15025550142"), so
  // compare digits only, and honour secondary numbers folded in by member merges.
  const ids = await prisma.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Member"
    WHERE "locationId" = ${locationId}
      AND "mergedIntoId" IS NULL
      AND (
        RIGHT(regexp_replace(COALESCE("phone", ''), '\\D', '', 'g'), 10) = ${digits}
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements_text(
            CASE WHEN jsonb_typeof("secondaryPhones") = 'array' THEN "secondaryPhones" ELSE '[]'::jsonb END
          ) AS sp(num)
          WHERE RIGHT(regexp_replace(sp.num, '\\D', '', 'g'), 10) = ${digits}
        )
      )
    LIMIT 25`;
  return ids.map((r) => r.id);
}

/**
 * Look up who a verified mobile number belongs to at this club.
 * `phone` must already be verified by SMS: this is what proves the person
 * signing up is the person on the record.
 */
export async function findReturningMember(locationId: string, phone: string, requiredDocumentIds: string[] = []): Promise<ReturningLookup> {
  const prisma = getPrisma();
  const digits = phone.replace(/\D/g, "").slice(-10);
  if (digits.length !== 10) return { kind: "new" };
  const ids = await memberIdsForPhone(locationId, digits);
  if (!ids.length) return { kind: "new" };
  const rows = await prisma.member.findMany({
    where: { id: { in: ids } },
    select: {
      id: true, status: true, firstName: true, lastName: true, email: true, dob: true, gender: true,
      addressLine1: true, addressLine2: true, city: true, state: true, zip: true, photoUrl: true, updatedAt: true,
      membershipSubscriptions: { where: { status: { in: LIVE_SUBSCRIPTION_STATUSES } }, select: { id: true }, take: 1 },
    },
  });
  const candidates = rows.map(({ membershipSubscriptions, ...m }) => ({ ...m, hasLiveSubscription: membershipSubscriptions.length > 0 }));
  const picked = pickReturning(candidates);
  if (picked.kind !== "returning") return picked;
  const { hasLiveSubscription, ...member } = picked.record;
  void hasLiveSubscription;

  const [emergency, signed, docs, cards] = await Promise.all([
    prisma.emergencyContact.findFirst({ where: { memberId: member.id }, select: { id: true } }),
    requiredDocumentIds.length
      ? prisma.documentAssignment.findMany({ where: { memberId: member.id, documentId: { in: requiredDocumentIds }, status: "SIGNED" }, select: { documentId: true, versionAtAssign: true } })
      : Promise.resolve([]),
    requiredDocumentIds.length ? prisma.document.findMany({ where: { id: { in: requiredDocumentIds } }, select: { id: true, version: true } }) : Promise.resolve([]),
    prisma.paymentMethod.findMany({ where: { memberId: member.id, squareCardId: { not: null }, status: "ACTIVE" }, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }], select: { id: true, brand: true, last4: true, expMonth: true, expYear: true } }),
  ]);
  const version = new Map(docs.map((d) => [d.id, d.version]));
  const signedDocumentIds = [...new Set(signed.filter((s) => s.versionAtAssign >= (version.get(s.documentId) ?? Infinity)).map((s) => s.documentId))];
  const now = new Date();
  const card = cards.find((c) => !c.expYear || !c.expMonth || c.expYear > now.getFullYear() || (c.expYear === now.getFullYear() && c.expMonth >= now.getMonth() + 1)) ?? null;

  return {
    kind: "returning",
    member,
    onFile: onFileFor(member, Boolean(emergency)),
    signedDocumentIds,
    card: card ? { id: card.id, brand: card.brand, last4: card.last4 } : null,
  };
}

/** Under 18 today, going by the birthdate on file. */
export function isMinorOn(dob: Date | null, on = new Date()): boolean {
  if (!dob) return false;
  let age = on.getUTCFullYear() - dob.getUTCFullYear();
  const m = on.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && on.getUTCDate() < dob.getUTCDate())) age--;
  return age < 18;
}

/**
 * Fill a sign-up request with what's on file. What we already hold wins over
 * anything typed, so a sign-up can't rewrite a past member's name, email or
 * birthdate; blanks on the record are filled from the form.
 */
export function applyOnFile(body: Record<string, unknown>, r: ReturningMember): void {
  const m = r.member;
  if (r.onFile.name) {
    body.firstName = m.firstName;
    body.lastName = m.lastName;
  }
  if (r.onFile.email) body.email = m.email;
  if (r.onFile.dob) body.dob = m.dob!.toISOString().slice(0, 10);
  // Left exactly as it is on the record (older records don't use the form's values).
  if (r.onFile.gender) delete body.gender;
  if (r.onFile.address) {
    body.addressLine1 = m.addressLine1;
    body.addressLine2 = m.addressLine2;
    body.city = m.city;
    body.state = m.state;
    body.zip = m.zip;
  }
}
