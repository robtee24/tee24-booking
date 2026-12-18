import { notFound } from "next/navigation";
import { getPrisma } from "@/lib/db";
import { getSquarePublicConfig, publicConfigFromCreds } from "@/lib/square";
import { SignupClient, type SignupFormProps } from "./SignupClient";
import { listSignupPromos } from "@/services/discount.service";
import { parseSignupFieldConfig, requiredSignupInputKeys } from "@/lib/signup-form-config";
import { sanitizeDocHtml } from "@/services/portal.service";

export type SignupSearchParams = Record<string, string | string[] | undefined>;

/**
 * Shared renderer for the public signup form.
 *
 * `/signup/<slug>` serves published forms only. `/signup-staging/<slug>` (`staging: true`)
 * also serves unpublished forms so they can be tested end-to-end before being switched on;
 * the client forwards the staging flag to /api/signup so submissions are accepted too.
 */
export async function SignupPage({ formSlug, sp, staging = false }: { formSlug: string; sp: SignupSearchParams; staging?: boolean }) {
  const props = await loadSignupProps({ formSlug, sp, staging });
  if (!props) notFound();
  return <SignupClient {...props} />;
}

/**
 * Everything the signup form needs, loaded on the server. Also used by the
 * reservation page, which shows the same form to a new guest before checkout.
 * Returns null when the form doesn't exist or isn't published (unless `staging`).
 */
export async function loadSignupProps({ formSlug, sp, staging = false }: { formSlug: string; sp: SignupSearchParams; staging?: boolean }): Promise<SignupFormProps | null> {
  const prisma = getPrisma();
  const form = await prisma.signupForm.findUnique({
    where: { slug: formSlug },
    include: { location: { select: { id: true, name: true, slug: true, organizationId: true, taxRateBps: true, cardSurchargeBps: true, currency: true } } },
  });

  if (!form || (!form.active && !staging)) return null;

  // Resolve allowed plans (+ location price overrides)
  const allowedPlanIds = (form.allowedPlanIds as string[] | null) ?? null;
  // Stay-with-us plans (cancelOfferOnly) are never sold at sign-up, even if a form lists them.
  const planWhere: Record<string, unknown> = { archived: false, cancelOfferOnly: false };
  if (allowedPlanIds && allowedPlanIds.length > 0) planWhere.id = { in: allowedPlanIds };

  const requiredDocIds = (form.requiredDocumentIds as string[] | null) ?? [];
  const [plans, overrides, customFieldDefs, documents, promos] = await Promise.all([
    prisma.membershipPlan.findMany({ where: planWhere, orderBy: [{ sortOrder: "asc" }, { productType: "asc" }, { priceCents: "asc" }] }),
    form.location ? prisma.membershipPricingOverride.findMany({ where: { locationId: form.location.id } }) : Promise.resolve([]),
    (() => {
      const ids = (form.customFieldIds as string[] | null) ?? [];
      return ids.length ? prisma.customFieldDefinition.findMany({ where: { id: { in: ids } }, orderBy: { sortOrder: "asc" } }) : Promise.resolve([]);
    })(),
    requiredDocIds.length
      ? prisma.document.findMany({ where: { id: { in: requiredDocIds }, active: true }, select: { id: true, name: true, description: true, bodyHtml: true, version: true } })
      : Promise.resolve([]),
    listSignupPromos({ organizationId: form.location?.organizationId ?? null, signupFormId: form.id }),
  ]);
  const overrideByPlan = new Map(overrides.map((o) => [o.planId, o]));

  // UTM capture for downstream attribution
  const utm = {
    source: typeof sp.utm_source === "string" ? sp.utm_source : null,
    medium: typeof sp.utm_medium === "string" ? sp.utm_medium : null,
    campaign: typeof sp.utm_campaign === "string" ? sp.utm_campaign : null,
    term: typeof sp.utm_term === "string" ? sp.utm_term : null,
    content: typeof sp.utm_content === "string" ? sp.utm_content : null,
  };

  const referralCode = typeof sp.ref === "string" ? sp.ref : null;
  // ?plan=<id|slug-ish> preselects a plan (used by the legacy /daypass redirect and marketing links).
  const planParam = typeof sp.plan === "string" ? sp.plan.trim().toLowerCase() : "";
  const preselected = planParam
    ? plans.find((p) => p.id.toLowerCase() === planParam) ?? plans.find((p) => p.name.toLowerCase().replace(/^the\s+/, "").replace(/\s+/g, "-") === planParam || p.name.toLowerCase().includes(planParam))
    : null;
  const square = form.location ? await getSquarePublicConfig(form.location.id) : publicConfigFromCreds(null);

  return {
      form: {
        id: form.id,
        slug: form.slug,
        name: form.name,
        description: form.description,
        defaultPlanId: preselected?.id ?? form.defaultPlanId,
        allowDiscountCode: form.allowDiscountCode,
        photoRequired: form.photoRequired,
        collectTax: form.collectTax,
        requiredFields: requiredSignupInputKeys(form.requiredFields, { photoRequired: form.photoRequired }),
        emergencyContactMode: parseSignupFieldConfig(form.requiredFields, { photoRequired: form.photoRequired }).emergencyContact,
        location: form.location
          ? {
              id: form.location.id,
              name: form.location.name,
              slug: form.location.slug,
              organizationId: form.location.organizationId,
              taxRateBps: form.location.taxRateBps,
              cardSurchargeBps: square.configured ? form.location.cardSurchargeBps : 0,
              currency: form.location.currency,
            }
          : null,
      },
      plans: plans.map((p) => {
        const o = overrideByPlan.get(p.id);
        return {
          id: p.id,
          name: p.name,
          description: p.description,
          priceCents: o?.priceCents ?? p.priceCents,
          signupFeeCents: o?.signupFeeCents ?? p.signupFeeCents,
          billingCadence: p.billingCadence,
          productType: p.productType,
          category: p.category,
          durationDays: p.durationDays,
          guestAddonCents: p.guestAddonCents,
          maxGuests: p.maxGuests,
          dayPassGuestPricing: p.dayPassGuestPricing,
          visitsPerPeriod: p.visitsPerPeriod,
          familyBundle: p.familyBundle,
          familyDiscountConfig: p.familyDiscountConfig,
        };
      }),
      promos,
      documents: documents.map((d) => ({ id: d.id, name: d.name, description: d.description, bodyHtml: sanitizeDocHtml(d.bodyHtml ?? ""), version: d.version })),
      customFields: customFieldDefs.map((d) => ({ id: d.id, name: d.name, type: d.type, required: d.required, options: (d.options as string[] | null) ?? null })),
      utm,
      referralCode,
      square,
      staging,
      // The link and the code on a gift certificate open the form ready to redeem it.
      giftEntry: sp.gift === "1",
  };
}
