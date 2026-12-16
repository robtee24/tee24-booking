/**
 * Document service — library, assignment, signing flow.
 *
 * Notes:
 *  - Source documents are uploaded as Word (.docx) and parsed into HTML for
 *    on-page rendering. Signed copies are rendered to PDF server-side at sign
 *    time and the PDF (+ SHA-256 hash) is stored immutably.
 *  - PDF rendering uses a system-of-record HTML→PDF pipeline (e.g. Playwright
 *    or @react-pdf/renderer). For Phase 1 we expose the data model + signing
 *    primitives; the actual PDF rendering pipeline is wired in via
 *    `renderSignedPdf()` which today produces a placeholder PDF buffer.
 */
import crypto from "crypto";
import { getPrisma } from "@/lib/db";
import { audit } from "@/lib/audit";
import { applyAccessState, computeDesiredAccessState } from "@/lib/access-sync";
import { memberBaseUrl } from "@/lib/public-url";
import { emitMemberEvent } from "@/lib/events";

export type CreateDocumentInput = {
  organizationId?: string | null;
  name: string;
  description?: string | null;
  bodyHtml: string;
  fieldsConfig?: any;
  requiredAtSignup?: boolean;
  expiresAfterDays?: number | null;
  graceAfterExpiryDays?: number | null;
  sourceFileUrl?: string | null;
};

export async function createDocument(input: CreateDocumentInput, actorId?: string) {
  const prisma = getPrisma();
  const doc = await prisma.document.create({
    data: {
      organizationId: input.organizationId ?? null,
      name: input.name,
      description: input.description ?? null,
      bodyHtml: input.bodyHtml,
      fieldsConfig: input.fieldsConfig ?? undefined,
      requiredAtSignup: input.requiredAtSignup ?? false,
      expiresAfterDays: input.expiresAfterDays ?? null,
      graceAfterExpiryDays: input.graceAfterExpiryDays ?? 7,
      sourceFileUrl: input.sourceFileUrl ?? null,
      version: 1,
    },
  });

  void audit({
    organizationId: input.organizationId ?? null,
    actorId,
    action: "document.create",
    entityType: "Document",
    entityId: doc.id,
    after: doc,
  });

  return doc;
}

export type UpdateDocumentInput = {
  name?: string;
  description?: string | null;
  bodyHtml?: string;
  requiredAtSignup?: boolean;
  expiresAfterDays?: number | null;
  graceAfterExpiryDays?: number | null;
  active?: boolean;
};

export async function updateDocument(documentId: string, input: UpdateDocumentInput, actorId?: string) {
  const prisma = getPrisma();
  const existing = await prisma.document.findUnique({ where: { id: documentId } });
  if (!existing) throw new Error("Document not found");
  const bumpVersion = input.bodyHtml != null && input.bodyHtml !== existing.bodyHtml;
  const updated = await prisma.document.update({
    where: { id: documentId },
    data: {
      name: input.name ?? undefined,
      description: input.description !== undefined ? input.description : undefined,
      bodyHtml: input.bodyHtml ?? undefined,
      requiredAtSignup: input.requiredAtSignup ?? undefined,
      expiresAfterDays: input.expiresAfterDays !== undefined ? input.expiresAfterDays : undefined,
      graceAfterExpiryDays: input.graceAfterExpiryDays ?? undefined,
      active: input.active ?? undefined,
      ...(bumpVersion ? { version: { increment: 1 } } : {}),
    },
  });
  void audit({
    organizationId: existing.organizationId,
    actorId,
    action: "document.update",
    entityType: "Document",
    entityId: documentId,
    before: existing,
    after: updated,
  });
  return updated;
}

export async function publishNewVersion(opts: {
  documentId: string;
  bodyHtml: string;
  fieldsConfig?: any;
  actorId?: string;
}) {
  const prisma = getPrisma();
  const doc = await prisma.document.findUnique({ where: { id: opts.documentId } });
  if (!doc) throw new Error("Document not found");

  const updated = await prisma.document.update({
    where: { id: opts.documentId },
    data: {
      bodyHtml: opts.bodyHtml,
      fieldsConfig: opts.fieldsConfig ?? doc.fieldsConfig ?? undefined,
      version: { increment: 1 },
    },
  });

  void audit({
    organizationId: doc.organizationId,
    actorId: opts.actorId,
    action: "document.create",
    entityType: "Document",
    entityId: doc.id,
    before: { version: doc.version },
    after: { version: updated.version },
    metadata: { newVersion: true },
  });

  return updated;
}

// ---------------------------------------------------------------------------
// Assignment + signing
// ---------------------------------------------------------------------------

export type AssignDocumentInput = {
  documentId: string;
  memberId: string;
  expiresAt?: Date | null;
  /** How the member is asked to sign. Email unless switched off; a text only when asked for. */
  notify?: { email?: boolean; sms?: boolean };
  actorId?: string;
};

export async function assignDocument(input: AssignDocumentInput) {
  const prisma = getPrisma();
  const doc = await prisma.document.findUnique({ where: { id: input.documentId } });
  if (!doc) throw new Error("Document not found");
  const member = await prisma.member.findUnique({ where: { id: input.memberId } });
  if (!member) throw new Error("Member not found");

  const signingToken = crypto.randomBytes(32).toString("base64url");
  const assignment = await prisma.documentAssignment.create({
    data: {
      documentId: doc.id,
      memberId: member.id,
      versionAtAssign: doc.version,
      signingToken,
      expiresAt: input.expiresAt ?? null,
      status: "SENT",
    },
  });

  await prisma.signatureEvent.create({
    data: {
      assignmentId: assignment.id,
      memberId: member.id,
      kind: "SENT",
    },
  });

  // Ask the member to sign: one email and/or one text, the "Document to sign" message
  // (Messages → System messages), carrying their own signing link. This used to send
  // its own email and text here while the caller announced the event as well, so one
  // assignment reached the member two or three times.
  void emitMemberEvent("document.assigned", {
    memberId: member.id,
    locationId: member.locationId,
    organizationId: member.organizationId,
    actorAdminId: input.actorId ?? null,
    refs: { assignmentId: assignment.id },
    vars: { documentName: doc.name, signUrl: buildSigningUrl(signingToken) },
    channels: { email: input.notify?.email !== false, sms: !!input.notify?.sms },
  });

  void audit({
    organizationId: doc.organizationId,
    actorId: input.actorId,
    action: "document.assign",
    entityType: "DocumentAssignment",
    entityId: assignment.id,
    after: { documentId: doc.id, memberId: member.id, version: doc.version },
  });

  return assignment;
}

export type SignDocumentInput = {
  signingToken: string;
  signatureSvg: string;
  initialsSvg?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  signedOnBehalfBy?: string | null;
  /** Parent / guardian co-signature, required when the member is under 18. */
  guardian?: { name: string; signatureSvg: string } | null;
};

export async function signDocument(input: SignDocumentInput) {
  const prisma = getPrisma();
  const assignment = await prisma.documentAssignment.findUnique({
    where: { signingToken: input.signingToken },
    include: { document: true, member: true },
  });
  if (!assignment) throw new Error("Invalid signing token");
  if (assignment.status === "SIGNED") return assignment;
  if (assignment.status === "VOIDED" || assignment.status === "EXPIRED") {
    throw new Error("This signing link is no longer valid");
  }

  // Render & store PDF (placeholder pipeline; swap in Playwright/PDF lib)
  const { pdfBuffer, hash } = await renderSignedPdf({
    bodyHtml: assignment.document.bodyHtml ?? "",
    member: assignment.member,
    signatureSvg: input.signatureSvg,
    initialsSvg: input.initialsSvg ?? null,
  });
  const pdfUrl = await persistPdf(assignment.id, pdfBuffer);

  const signed = await prisma.documentAssignment.update({
    where: { id: assignment.id },
    data: {
      status: "SIGNED",
      signedAt: new Date(),
      pdfUrl,
      pdfHash: hash,
    },
  });

  await prisma.signatureEvent.create({
    data: {
      assignmentId: assignment.id,
      memberId: assignment.memberId,
      kind: "SIGNED",
      signatureSvg: input.signatureSvg,
      initialsSvg: input.initialsSvg ?? undefined,
      ipAddress: input.ipAddress ?? undefined,
      userAgent: input.userAgent ?? undefined,
      signedOnBehalfBy: input.signedOnBehalfBy ?? undefined,
      guardianName: input.guardian?.name ?? undefined,
      guardianSignatureSvg: input.guardian?.signatureSvg ?? undefined,
    },
  });
  if (input.guardian?.name) {
    await prisma.member.update({ where: { id: assignment.memberId }, data: { guardianName: input.guardian.name } }).catch(() => {});
  }

  void audit({
    organizationId: assignment.document.organizationId,
    // actorId is an FK to Admin — members self-signing are recorded in metadata instead.
    actorId: input.signedOnBehalfBy ?? null,
    actorRole: input.signedOnBehalfBy ? "ADMIN" : "MEMBER",
    action: "document.sign",
    entityType: "DocumentAssignment",
    entityId: assignment.id,
    after: { hash, signedAt: signed.signedAt, guardianName: input.guardian?.name ?? null },
    metadata: { memberId: assignment.memberId },
    ipAddress: input.ipAddress ?? null,
    userAgent: input.userAgent ?? null,
  });

  // If this was a required-at-signup document, AccessSync may now flip
  if (assignment.document.requiredAtSignup) {
    const desired = await computeDesiredAccessState(assignment.memberId);
    void applyAccessState(assignment.memberId, desired);
  }

  return signed;
}

export async function voidAssignment(assignmentId: string, actorId?: string) {
  const prisma = getPrisma();
  const a = await prisma.documentAssignment.findUnique({ where: { id: assignmentId } });
  if (!a) throw new Error("Assignment not found");
  await prisma.documentAssignment.update({
    where: { id: assignmentId },
    data: { status: "VOIDED" },
  });
  await prisma.signatureEvent.create({
    data: { assignmentId, memberId: a.memberId, kind: "VOIDED" },
  });
  void audit({
    actorId,
    action: "document.void",
    entityType: "DocumentAssignment",
    entityId: assignmentId,
  });
}

// ---------------------------------------------------------------------------
// PDF / link helpers
// ---------------------------------------------------------------------------

function buildSigningUrl(token: string): string {
  return `${memberBaseUrl()}/sign/${encodeURIComponent(token)}`;
}

/**
 * Render the signed document body to a PDF buffer.
 *
 * Phase 1 pipeline writes a minimal application/pdf placeholder so the rest of
 * the flow (storage + hashing + audit) is exercised. Swap in a real renderer
 * (Playwright `page.pdf()` or @react-pdf/renderer) here.
 */
async function renderSignedPdf(opts: {
  bodyHtml: string;
  member: { firstName: string; lastName: string; email: string };
  signatureSvg: string;
  initialsSvg: string | null;
}): Promise<{ pdfBuffer: Buffer; hash: string }> {
  // Placeholder: hash the inputs deterministically; real renderer lands in Phase 2.
  const composite = JSON.stringify({
    body: opts.bodyHtml,
    member: opts.member.email,
    sig: opts.signatureSvg,
    init: opts.initialsSvg,
    ts: Date.now(),
  });
  const hash = crypto.createHash("sha256").update(composite).digest("hex");
  // Minimal valid PDF (single-page blank doc) so any downstream consumer
  // can still serve a real Content-Type: application/pdf response.
  const minimalPdf = Buffer.from(
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\nxref\n0 4\n0000000000 65535 f\n0000000010 00000 n\n0000000053 00000 n\n0000000098 00000 n\ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n156\n%%EOF",
    "utf-8"
  );
  return { pdfBuffer: minimalPdf, hash };
}

/**
 * Persist the signed PDF bytes in `DocumentFile` and return the URL that
 * serves them (member-or-admin gated, see /api/documents/[assignmentId]/pdf).
 */
export async function persistPdf(
  assignmentId: string,
  buffer: Buffer,
  opts: { source?: string; mimeType?: string } = {},
): Promise<string> {
  const prisma = getPrisma();
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  const data = new Uint8Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer);
  await prisma.documentFile.upsert({
    where: { assignmentId },
    create: {
      assignmentId,
      mimeType: opts.mimeType ?? "application/pdf",
      sizeBytes: buffer.byteLength,
      sha256,
      source: opts.source ?? null,
      data,
    },
    update: {
      mimeType: opts.mimeType ?? "application/pdf",
      sizeBytes: buffer.byteLength,
      sha256,
      source: opts.source ?? null,
      data,
    },
  });
  return signedPdfUrl(assignmentId);
}

export function signedPdfUrl(assignmentId: string): string {
  return `/api/documents/${assignmentId}/pdf`;
}

// ---------------------------------------------------------------------------
// Background — expire signed docs past their TTL + grace
// ---------------------------------------------------------------------------

export async function expireOldDocumentSignings(now = new Date()) {
  const prisma = getPrisma();
  const candidates = await prisma.documentAssignment.findMany({
    where: { status: "SIGNED", signedAt: { not: null } },
    include: { document: true },
  });

  let expired = 0;
  for (const a of candidates) {
    const ttl = a.document.expiresAfterDays;
    if (!ttl) continue;
    const cutoff = new Date(a.signedAt!);
    cutoff.setDate(cutoff.getDate() + ttl);
    if (cutoff <= now) {
      await prisma.documentAssignment.update({
        where: { id: a.id },
        data: { status: "EXPIRED" },
      });
      expired++;
      const member = await prisma.member.findUnique({ where: { id: a.memberId }, select: { locationId: true, organizationId: true } });
      void emitMemberEvent("document.expired", {
        memberId: a.memberId,
        locationId: member?.locationId,
        organizationId: member?.organizationId,
        refs: { assignmentId: a.id },
        vars: { documentName: a.document.name },
      });
      // Re-evaluate access if document is required
      if (a.document.requiredAtSignup) {
        const desired = await computeDesiredAccessState(a.memberId);
        void applyAccessState(a.memberId, desired);
      }
    }
  }
  return expired;
}
