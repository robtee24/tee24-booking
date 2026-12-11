"use client";

/**
 * Member cancellation flow.
 *   reason → why are you cancelling (required)
 *   offer  → would you rather move to the stay-with-us plan (The Gilmore Plus)? Only when one is on offer.
 *   done   → what happened
 * The server (services/retention-offer.service.ts) re-checks everything on each step.
 */
import React from "react";
import { useRouter } from "next/navigation";
import { Button, Modal, Textarea } from "@/components/ui";
import { CANCEL_REASON_OTHER, visitAllowanceLabel } from "@/lib/cancellation";
import type { AcceptedOffer, CancelFlow } from "@/services/retention-offer.service";

type Step = "loading" | "reason" | "offer" | "done";

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`.replace(/\.00$/, "");
// Renewal dates are calendar dates stored at midnight UTC; shown in UTC so they match the Membership page and our emails.
const longDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");
const per = (cadence: string) => (cadence === "MONTHLY" ? "month" : cadence === "ANNUAL" || cadence === "YEARLY" ? "year" : cadence.toLowerCase());

/** Mounted fresh each time it is opened (see MembershipActions), so state starts clean. */
export function CancelMembershipModal({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [step, setStep] = React.useState<Step>("loading");
  const [flow, setFlow] = React.useState<CancelFlow | null>(null);
  const [reason, setReason] = React.useState("");
  const [details, setDetails] = React.useState("");
  const [busy, setBusy] = React.useState<"accept" | "cancel" | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [doneText, setDoneText] = React.useState<{ title: string; body: string } | null>(null);

  React.useEffect(() => {
    let live = true;
    fetch("/api/portal/membership/cancel", { cache: "no-store" })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
        return json.flow as CancelFlow;
      })
      .then((f) => {
        if (!live) return;
        setFlow(f);
        setStep("reason");
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : "Something went wrong");
      });
    return () => {
      live = false;
    };
  }, []);

  function close() {
    if (step === "done") router.refresh();
    onClose();
  }

  async function post(body: Record<string, unknown>) {
    const res = await fetch("/api/portal/membership/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
    return json;
  }

  const reasonOk = Boolean(reason) && (reason !== CANCEL_REASON_OTHER || details.trim().length >= 3);

  async function acceptOffer() {
    setBusy("accept");
    setError(null);
    try {
      const { offer } = (await post({ action: "accept-offer", reason, details: details.trim() || undefined })) as { offer: AcceptedOffer };
      setDoneText(
        offer.applied === "scheduled"
          ? {
              title: `You're moving to ${offer.planName}`,
              body: `Your current membership stays exactly as it is until ${longDate(offer.effectiveAt)}. From then you'll pay ${money(offer.priceCents)} a month. Nothing is charged today, and we've emailed you the details.`,
            }
          : { title: `You're now on ${offer.planName}`, body: `Your membership is ${money(offer.priceCents)} a month from your next payment. We've emailed you the details.` },
      );
      setStep("done");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  }

  async function sendCancellation() {
    setBusy("cancel");
    setError(null);
    try {
      await post({ action: "cancel", reason, details: details.trim() || undefined });
      setDoneText({ title: "Cancellation request received", body: "A team member will confirm your end date shortly. You keep your access until then." });
      setStep("done");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  }

  let title = "Cancel membership";
  let body: React.ReactNode = error ? <p className="text-apple-sm text-apple-red">{error}</p> : <p className="text-apple-sm text-apple-text-secondary">Loading…</p>;
  let footer: React.ReactNode = <Button variant="secondary" onClick={close}>Close</Button>;

  if (step === "done" && doneText) {
    title = doneText.title;
    body = <p className="text-apple-sm text-apple-text-secondary">{doneText.body}</p>;
    footer = <Button onClick={close}>Done</Button>;
  } else if (step === "reason" && flow) {
    title = "Why are you cancelling?";
    body = (
      <div className="space-y-3">
        <p className="text-apple-sm text-apple-text-secondary">Please pick the reason that fits best. It helps us get better.</p>
        <div role="radiogroup" aria-label="Reason for cancelling" className="space-y-2">
          {flow.reasons.map((r) => (
            <label
              key={r}
              className={`flex cursor-pointer items-center gap-3 rounded-apple-sm border px-3 py-2.5 text-apple-sm ${reason === r ? "border-apple-blue bg-apple-blue/5 text-apple-text" : "border-apple-border text-apple-text-secondary hover:bg-apple-fill-secondary/60"}`}
            >
              <input type="radio" name="cancel-reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="h-4 w-4 accent-apple-blue" />
              {r}
            </label>
          ))}
        </div>
        <Textarea
          label={reason === CANCEL_REASON_OTHER ? "Tell us more (required)" : "Anything else we should know? (optional)"}
          rows={2}
          maxLength={500}
          value={details}
          onChange={(e) => setDetails(e.target.value)}
        />
        {error && <p className="text-apple-sm text-apple-red">{error}</p>}
      </div>
    );
    footer = (
      <>
        <Button variant="secondary" onClick={close} disabled={busy !== null}>Keep my membership</Button>
        {flow.offer ? (
          <Button variant="danger" onClick={() => { setError(null); setStep("offer"); }} disabled={!reasonOk}>Continue</Button>
        ) : (
          <Button variant="danger" onClick={() => void sendCancellation()} loading={busy === "cancel"} disabled={!reasonOk}>Send cancellation request</Button>
        )}
      </>
    );
  } else if (step === "offer" && flow?.offer) {
    const offer = flow.offer;
    const allowance = visitAllowanceLabel(offer.visitsPerPeriod, offer.visitPeriod);
    title = `Before you go: ${offer.name}`;
    body = (
      <div className="space-y-4">
        <p className="text-apple-sm text-apple-text-secondary">
          Would you like to downgrade to <strong className="text-apple-text">{offer.name}</strong> instead of cancelling? You stay a member for a lot less and only pay more when you come in.
        </p>
        <div className="rounded-apple-sm border border-apple-blue/30 bg-apple-blue/5 p-4">
          <div className="flex items-baseline justify-between gap-3">
            <div className="text-apple-base font-semibold text-apple-text">{offer.name}</div>
            <div className="text-apple-lg font-semibold text-apple-text">
              {money(offer.priceCents)}
              <span className="text-apple-xs font-normal text-apple-text-secondary"> / {per(offer.billingCadence)}</span>
            </div>
          </div>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-apple-sm text-apple-text-secondary">
            <li>{allowance ? `${allowance.charAt(0).toUpperCase()}${allowance.slice(1)} included` : "Unlimited visits"}</li>
            {offer.extraVisitCents != null && <li>Each additional visit is {money(offer.extraVisitCents)}, charged to your card on file when you come in</li>}
            <li>Keep your Tee24 app, door access and bay reservations</li>
          </ul>
          <p className="mt-3 text-apple-xs text-apple-text-secondary">
            {offer.effectiveAt
              ? `Your membership will change to ${offer.name} at your next renewal date, ${longDate(offer.effectiveAt)}. Until then you keep ${flow.membership.displayName} exactly as it is, and nothing is charged now.`
              : `Your membership will change to ${offer.name} straight away.`}
          </p>
          {offer.feesNote && <p className="mt-1 text-apple-xs text-apple-text-tertiary">{offer.feesNote}</p>}
        </div>
        {error && <p className="text-apple-sm text-apple-red">{error}</p>}
      </div>
    );
    footer = (
      <>
        <Button variant="secondary" onClick={() => void sendCancellation()} loading={busy === "cancel"} disabled={busy === "accept"}>No thanks, cancel my membership</Button>
        <Button onClick={() => void acceptOffer()} loading={busy === "accept"} disabled={busy === "cancel"}>Switch to {offer.name}</Button>
      </>
    );
  }

  return (
    <Modal open onClose={close} title={title} footer={footer}>
      {body}
    </Modal>
  );
}
