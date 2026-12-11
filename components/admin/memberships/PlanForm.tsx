"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardHeader, Input, Select, Textarea, useToast } from "@/components/ui";
import { EMPTY_PLAN, planToFormValues, toCents, type PlanFormValues } from "./plan-form-values";

export { EMPTY_PLAN, planToFormValues };
export type { PlanFormValues };

export function PlanForm({
  slug,
  planId,
  initial,
  activeSubscriptions = 0,
}: {
  slug: string;
  /** When set, the form edits this plan (PATCH); otherwise it creates one (POST). */
  planId?: string;
  initial: PlanFormValues;
  activeSubscriptions?: number;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [form, setForm] = useState<PlanFormValues>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isEdit = !!planId;
  const isDayPass = form.productType === "DAY_PASS";
  const isRecurring = form.productType === "RECURRING";

  function set<K extends keyof PlanFormValues>(k: K, v: PlanFormValues[K]) {
    setForm((f) => ({ ...f, [k]: v }));
  }
  function setTier(i: number, v: string) {
    setForm((f) => {
      const next = [...f.dayPassGuestPrices];
      next[i] = v;
      return { ...f, dayPassGuestPrices: next };
    });
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      // Day passes: the price of each guest. Memberships: the total add-on for 1, 2, 3 guests, stored as the step between them.
      const entered = form.dayPassGuestPrices.map((v) => v.trim());
      const filled = entered.findIndex((v) => v === "");
      const amounts = (filled === -1 ? entered : entered.slice(0, filled)).map(toCents);
      if (!isDayPass && amounts.some((c, i) => i > 0 && c < amounts[i - 1]!)) throw new Error("Each guest total must be at least the one before it.");
      const tiers = isDayPass ? amounts : amounts.map((c, i) => c - (i > 0 ? amounts[i - 1]! : 0));
      const payload = {
        locationSlug: slug,
        name: form.name,
        description: form.description || null,
        productType: form.productType,
        category: form.category,
        priceCents: toCents(form.price),
        signupFeeCents: toCents(form.signupFee),
        billingCadence: form.billingCadence,
        durationDays: form.durationDays ? Number(form.durationDays) : null,
        familyBundle: form.familyBundle,
        visitsPerPeriod: form.visitsPerPeriod ? Number(form.visitsPerPeriod) : null,
        visitPeriod: form.visitPeriod,
        extraVisitCents: form.visitsPerPeriod && form.extraVisit.trim() !== "" ? toCents(form.extraVisit) : null,
        cancelOfferOnly: form.cancelOfferOnly,
        guestAddonCents: !isDayPass && tiers.length ? tiers[0]! : null,
        maxGuests: tiers.length,
        dayPassGuestPricing: tiers.length ? tiers : null,
        bayUnlimitedGuests: form.bayUnlimitedGuests,
        sortOrder: Number(form.sortOrder) || 0,
        archived: form.archived,
      };
      const res = await fetch(isEdit ? `/api/admin/memberships/${planId}` : "/api/admin/memberships", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
      toast({ tone: "success", title: isEdit ? "Plan updated" : "Plan created" });
      router.push(`/admin/locations/${slug}/members/memberships`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit}>
      <div className="space-y-6">
        <Card>
          <CardHeader title="Basics" />
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input label="Plan name" required value={form.name} onChange={(e) => set("name", e.target.value)} />
            <Select label="Product type" value={form.productType} onChange={(e) => set("productType", e.target.value)}>
              <option value="RECURRING">Recurring membership</option>
              <option value="ONE_OFF">One-off (e.g. annual)</option>
              <option value="DAY_PASS">Day pass</option>
              <option value="PUNCH_CARD">Punch card</option>
              <option value="BUNDLE">Bundle</option>
              <option value="COMP">Comp / sponsored</option>
            </Select>
            <Select label="Category" value={form.category} onChange={(e) => set("category", e.target.value)}>
              <option value="MEMBER">Member</option>
              <option value="VISITOR">Visitor</option>
            </Select>
            <Input label="Display order" type="number" value={form.sortOrder} onChange={(e) => set("sortOrder", e.target.value)} hint="Lower shows first on the signup form." />
            <div className="sm:col-span-2">
              <Textarea label="Description" rows={3} value={form.description} onChange={(e) => set("description", e.target.value)} hint="Shown to members on the signup form — keep it customer-facing." />
            </div>
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Pricing"
            subtitle={isEdit && activeSubscriptions > 0 ? `Changing the price here affects new signups and plan changes only — the ${activeSubscriptions} current subscription${activeSubscriptions === 1 ? "" : "s"} keep the price they signed up at.` : undefined}
          />
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Input label="Price ($)" type="number" min="0" step="0.01" value={form.price} onChange={(e) => set("price", e.target.value)} />
            <Input label="Signup fee ($)" type="number" min="0" step="0.01" value={form.signupFee} onChange={(e) => set("signupFee", e.target.value)} />
            <Select label="Billing cadence" value={form.billingCadence} onChange={(e) => set("billingCadence", e.target.value)}>
              <option value="MONTHLY">Monthly</option>
              <option value="YEARLY">Yearly</option>
              <option value="WEEKLY">Weekly</option>
              <option value="ONE_OFF">One-off</option>
            </Select>
            <Input label="Duration (days, optional)" type="number" min="0" value={form.durationDays} onChange={(e) => set("durationDays", e.target.value)} hint="For day passes / fixed-term plans" />
          </div>
          <div className="mt-3">
            <label className="flex items-center gap-2 text-apple-sm text-apple-text">
              <input type="checkbox" checked={form.familyBundle} onChange={(e) => set("familyBundle", e.target.checked)} className="h-4 w-4 rounded accent-apple-blue" />
              Family bundle
            </label>
          </div>
        </Card>

        <Card>
          <CardHeader
            title="Guests"
            subtitle={
              isDayPass
                ? "Ask day-pass buyers how many guests are coming and price each one. Leave all blank for no guest option."
                : "Let members bring complimentary guests on every visit for an add-on each period. Enter the total add-on for 1, 2 and 3 guests (for example 25, 40, 50). The membership shows as “Plan + Guest”. Leave all blank for no guest option."
            }
          />
          {isDayPass ? (
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
              {form.dayPassGuestPrices.map((v, i) => (
                <Input key={i} label={`Guest ${i + 1} ($)`} type="number" min="0" step="0.01" value={v} onChange={(e) => setTier(i, e.target.value)} placeholder="—" hint={i === 0 ? "Price of the first guest" : `Added when they bring a ${i + 1}${i === 1 ? "nd" : "rd"} guest`} />
              ))}
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
              {form.dayPassGuestPrices.map((v, i) => (
                <Input key={i} label={`${i + 1} guest${i === 0 ? "" : "s"} ($ / ${form.billingCadence === "YEARLY" ? "year" : form.billingCadence === "WEEKLY" ? "week" : "month"})`} type="number" min="0" step="0.01" value={v} onChange={(e) => setTier(i, e.target.value)} placeholder="—" hint={i === 0 ? "Add-on for one guest" : `Total add-on for ${i + 1} guests`} />
              ))}
            </div>
          )}
          {!isDayPass && !isRecurring && <p className="mt-2 text-apple-xs text-apple-text-tertiary">Guest add-ons are billed with each period; for one-off plans the add-on is charged once.</p>}
          <label className="mt-4 flex items-start gap-2 text-apple-sm text-apple-text">
            <input type="checkbox" checked={form.bayUnlimitedGuests} onChange={(e) => set("bayUnlimitedGuests", e.target.checked)} className="mt-0.5 h-4 w-4 rounded accent-apple-blue" />
            <span>
              No guest limit at the bay
              <span className="block text-apple-xs text-apple-text-tertiary">For the PGA membership. Holders sign in at the bay kiosk with their phone number and are never asked about extra players or guest fees.</span>
            </span>
          </label>
        </Card>

        <Card>
          <CardHeader title="Visit allowance" subtitle="Enforced when members unlock the door from the app. Leave blank for unlimited. Multiple visits on the same day count once." />
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input label="Visits per period" type="number" min="1" max="365" value={form.visitsPerPeriod} onChange={(e) => set("visitsPerPeriod", e.target.value)} placeholder="Unlimited" hint="e.g. 3 for The Noonan" />
            <Select label="Period" value={form.visitPeriod} onChange={(e) => set("visitPeriod", e.target.value)} hint="Rolling from the member's signup day, not the calendar month.">
              <option value="ROLLING_MONTH">Rolling month (from signup day)</option>
              <option value="ROLLING_WEEK">Rolling week</option>
            </Select>
            <Input
              label="Extra visit price ($)"
              type="number"
              min="0"
              step="0.01"
              value={form.extraVisit}
              onChange={(e) => set("extraVisit", e.target.value)}
              disabled={!form.visitsPerPeriod}
              placeholder="Door locks at the limit"
              hint="When set, members keep their access past the allowance and each extra visit day is charged to their card on file."
            />
          </div>
        </Card>

        <Card>
          <CardHeader title="Cancellation offer" subtitle="A stay-with-us plan is offered to members when they ask to cancel, as a cheaper alternative to leaving." />
          <label className="mt-4 flex items-start gap-2 text-apple-sm text-apple-text">
            <input type="checkbox" checked={form.cancelOfferOnly} onChange={(e) => set("cancelOfferOnly", e.target.checked)} className="mt-0.5 h-4 w-4 rounded accent-apple-blue" />
            <span>
              Only offer this plan in the cancellation flow
              <span className="block text-apple-xs text-apple-text-tertiary">It is never shown at sign-up or in the member&apos;s change-plan list, and it is a flat price: discounts don&apos;t apply. Staff can still put a member on it.</span>
            </span>
          </label>
        </Card>

        {isEdit && (
          <Card>
            <CardHeader title="Availability" />
            <label className="mt-4 flex items-start gap-2 text-apple-sm text-apple-text">
              <input type="checkbox" checked={form.archived} onChange={(e) => set("archived", e.target.checked)} className="mt-0.5 h-4 w-4 rounded accent-apple-blue" />
              <span>
                Archived
                <span className="block text-apple-xs text-apple-text-tertiary">Hidden from signup forms and new subscriptions. Existing subscriptions keep billing as normal.</span>
              </span>
            </label>
          </Card>
        )}

        {error && <p className="text-apple-sm text-apple-red">{error}</p>}

        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" type="button" onClick={() => router.back()}>Cancel</Button>
          <Button type="submit" loading={saving}>{isEdit ? "Save changes" : "Create plan"}</Button>
        </div>
      </div>
    </form>
  );
}
