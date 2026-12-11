"use client";

import React from "react";
import { Button } from "@/components/ui";

export function UnsubscribeClient({ token, email, subscribed }: { token: string; email: string; subscribed: boolean }) {
  const [on, setOn] = React.useState(subscribed);
  const [changed, setChanged] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function set(resubscribe: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/unsubscribe/${encodeURIComponent(token)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resubscribe }) });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(data?.error ?? "Something went wrong. Please try again.");
      setOn(resubscribe);
      setChanged(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1 className="text-apple-xl font-semibold text-apple-text">{on ? "Stop news and offers from Tee24?" : changed ? "You're unsubscribed" : "You're already unsubscribed"}</h1>
      <p className="mt-2 text-apple-sm text-apple-text-secondary">
        {on
          ? `We'll stop sending news and offers to ${email}.${changed ? " You're back on the list for now." : ""}`
          : `We won't send news or offers to ${email} any more.`}
      </p>
      <p className="mt-2 text-apple-xs text-apple-text-tertiary">Receipts, booking confirmations and messages about your account are not affected.</p>
      <div className="mt-5 flex justify-center">
        {on ? (
          <Button onClick={() => void set(false)} loading={busy}>Unsubscribe</Button>
        ) : (
          <Button variant="secondary" onClick={() => void set(true)} loading={busy}>That was a mistake, keep sending</Button>
        )}
      </div>
      {error && <p className="mt-3 text-apple-sm text-apple-red">{error}</p>}
    </>
  );
}
