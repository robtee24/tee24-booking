"use client";

/**
 * Too-many-players alerts from the bay kiosks: one location's (Troubleshoot ->
 * Bay Alerts) or every location's (Organization -> Unauthorized Players).
 *
 * Each alert says who was playing, what the kiosk counted against what the
 * reservation allows, and what the player answered. From kiosk 1.5.6 it also
 * carries the screenshot of GSPro the players were counted in, with the rows of
 * the player list that were counted outlined, so a reviewer can see at a glance
 * whether the kiosk read the screen correctly.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Camera, Check, ClipboardCheck, ExternalLink, LogOut, RefreshCw } from "lucide-react";
import { Badge, Button, Card, CardHeader, EmptyState, Textarea, useToast } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import { rowBox } from "@/lib/guest-violation-evidence";
import type { listGuestViolations } from "@/services/bay-players.service";

export type GuestAlertItem = Awaited<ReturnType<typeof listGuestViolations>>[number];

const usd = (cents: number) => `$${(cents / 100).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
const players = (n: number) => `${n} ${n === 1 ? "player" : "players"}`;

function fmt(iso: string, tz: string, opts: Intl.DateTimeFormatOptions) {
  try {
    return new Date(iso).toLocaleString("en-US", { timeZone: tz, ...opts });
  } catch {
    return new Date(iso).toLocaleString("en-US", opts);
  }
}

/** The screenshot the kiosk counted the players in, with the counted rows outlined. */
function Screenshot({ item }: { item: GuestAlertItem }) {
  const ev = item.evidence;
  const [failed, setFailed] = useState(false);

  if (!item.hasImage) {
    return (
      <div className="rounded-apple-sm border border-dashed border-apple-border px-3 py-3 text-apple-xs text-apple-text-secondary">
        <span className="font-medium text-apple-text">No screenshot.</span>{" "}
        {ev?.error ? `The kiosk could not send one: ${ev.error}.` : "This bay's kiosk is older than 1.5.6, which is the first version that sends the screenshot the players were counted in."}
        {ev && ev.rows.length > 0 && <> It read these rows as players: {ev.rows.map((r) => `“${r.text}”`).join(", ")}.</>}
      </div>
    );
  }

  const src = `/api/admin/bay-alerts/${encodeURIComponent(item.id)}/image`;
  const boxes = ev ? ev.rows.map((r) => rowBox(r, ev.w, ev.h)) : [];
  // The picture is taken a moment after the count that raised the alert; say so when the two differ.
  const readHere = ev?.playerCount ?? null;
  return (
    <figure className="space-y-2">
      <div className="relative overflow-hidden rounded-apple-sm border border-apple-border bg-black">
        {failed ? (
          <p className="px-3 py-6 text-center text-apple-xs text-white/70">The screenshot could not be loaded.</p>
        ) : (
          <>
            {/* A private, signed-in-only picture straight from our own API: nothing for the image optimizer to do. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src} alt={`GSPro on bay ${item.bayNumber} when the kiosk counted ${players(item.playerCount)}`} className="block w-full" onError={() => setFailed(true)} />
            {boxes.map((b, i) =>
              b ? (
                <span
                  key={i}
                  aria-hidden
                  className="pointer-events-none absolute rounded-[3px] border-2 border-apple-orange shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
                  style={{ left: `${b.left}%`, top: `${b.top}%`, width: `${b.width}%`, height: `${b.height}%` }}
                />
              ) : null,
            )}
          </>
        )}
      </div>
      <figcaption className="text-apple-xs text-apple-text-secondary">
        GSPro on bay {item.bayNumber}
        {ev?.at ? `, ${fmt(ev.at, item.location.timezone, { hour: "numeric", minute: "2-digit", second: "2-digit" })}` : ""}, just before the kiosk put its message up.{" "}
        {ev && ev.rows.length > 0 ? (
          <>
            Each outlined row is one player the kiosk counted ({ev.rows.length}): {ev.rows.map((r) => `“${r.text}”`).join(", ")}.
            {readHere != null && readHere !== item.playerCount && <> The alert was raised for {players(item.playerCount)}; this picture, taken a moment later, shows {readHere}.</>}
          </>
        ) : (
          <>The kiosk could not read the player list in this picture, taken a moment after the count of {item.playerCount} that raised the alert.</>
        )}{" "}
        <a href={src} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-apple-blue hover:underline">
          Open full size <ExternalLink className="h-3 w-3" />
        </a>
      </figcaption>
    </figure>
  );
}

export function GuestAlertsClient({
  locationSlug,
  initialItems,
  focusId,
}: {
  /** One location's alerts; leave out for every location the admin can manage. */
  locationSlug?: string;
  initialItems: GuestAlertItem[];
  focusId: string | null;
}) {
  const [items, setItems] = useState<GuestAlertItem[]>(initialItems);
  const [open, setOpen] = useState<string | null>(focusId);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  // "Mark all reviewed" asks once before it does it.
  const [confirmAll, setConfirmAll] = useState(false);
  const pending = useMemo(() => items.filter((i) => !i.reviewedAt).length, [items]);
  // Start on what still needs someone, unless the link that brought us here points at a reviewed alert.
  const [view, setView] = useState<"pending" | "all">(() => {
    const focused = focusId ? initialItems.find((i) => i.id === focusId) : undefined;
    return initialItems.some((i) => !i.reviewedAt) && !focused?.reviewedAt ? "pending" : "all";
  });
  const { toast } = useToast();
  const router = useRouter();
  const focusRef = useRef<HTMLLIElement | null>(null);
  const showLocation = !locationSlug && new Set(items.map((i) => i.location.slug)).size > 1;

  useEffect(() => {
    if (focusId && focusRef.current) focusRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusId]);

  async function refresh() {
    setBusy("refresh");
    try {
      const r = await fetch(`/api/admin/bay-alerts${locationSlug ? `?locationSlug=${encodeURIComponent(locationSlug)}` : ""}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Failed to load");
      setItems(j.items as GuestAlertItem[]);
    } catch (e) {
      toast({ tone: "error", title: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function review(id: string) {
    setBusy("review" + id);
    try {
      const r = await fetch("/api/admin/bay-alerts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action: "review", notes: notes[id] ?? "" }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Failed");
      toast({ tone: "success", title: "Marked reviewed" });
      // The count next to Unauthorized Players in the menu comes from the server.
      router.refresh();
      await refresh();
    } catch (e) {
      toast({ tone: "error", title: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function reviewAll() {
    setBusy("review-all");
    try {
      const r = await fetch("/api/admin/bay-alerts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "review-all", locationSlug }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Failed");
      const n = Number(j.reviewed ?? 0);
      toast({ tone: "success", title: `${n} alert${n === 1 ? "" : "s"} marked reviewed` });
      setConfirmAll(false);
      router.refresh();
      await refresh();
    } catch (e) {
      toast({ tone: "error", title: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const shown = view === "pending" ? items.filter((i) => !i.reviewedAt || i.id === open) : items;

  return (
    <Card>
      <CardHeader
        title={`${items.length} alert${items.length === 1 ? "" : "s"}`}
        subtitle={pending ? `${pending} awaiting review.` : "Everything has been reviewed."}
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {pending > 0 &&
              (confirmAll ? (
                <>
                  <span className="text-apple-xs text-apple-text-secondary">Mark every alert waiting as reviewed?</span>
                  <Button size="sm" onClick={() => void reviewAll()} loading={busy === "review-all"}>
                    Yes, mark all
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setConfirmAll(false)} disabled={busy === "review-all"}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button variant="secondary" size="sm" iconLeft={<Check className="h-4 w-4" />} onClick={() => setConfirmAll(true)}>
                  Mark all reviewed
                </Button>
              ))}
            <div className="inline-flex rounded-apple-sm border border-apple-border p-0.5" role="group" aria-label="Which alerts to show">
              {(["pending", "all"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setView(v)}
                  aria-pressed={view === v}
                  className={`rounded-[6px] px-3 py-1 text-apple-xs font-medium ${view === v ? "bg-apple-text text-white" : "text-apple-text-secondary hover:text-apple-text"}`}
                >
                  {v === "pending" ? `Needs review (${pending})` : `All (${items.length})`}
                </button>
              ))}
            </div>
            <Button variant="secondary" size="sm" iconLeft={<RefreshCw className="h-4 w-4" />} onClick={() => void refresh()} loading={busy === "refresh"}>
              Refresh
            </Button>
          </div>
        }
      />
      {items.length === 0 ? (
        <EmptyState
          icon={<AlertTriangle className="h-6 w-6" />}
          title="No alerts"
          description="When a round on a bay has more players than the reservation allows, the kiosk asks the players about it. What they answered shows up here, with the screenshot the players were counted in."
        />
      ) : shown.length === 0 ? (
        <EmptyState icon={<Check className="h-6 w-6" />} title="Nothing waiting for review" description="Choose All to see the alerts that have been reviewed." />
      ) : (
        <ul className="mt-4 divide-y divide-apple-border">
          {shown.map((it) => {
            const isOpen = open === it.id;
            const focused = focusId === it.id;
            const tz = it.location.timezone;
            return (
              <li key={it.id} ref={focused ? focusRef : undefined} className={`py-4 ${focused ? "-mx-3 rounded-apple bg-apple-orange/5 px-3" : ""}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-apple-sm font-semibold text-apple-text">
                        {showLocation ? `${it.location.name} · ` : ""}Bay {it.bayNumber} · {it.playerCount} players, {it.allowedPlayers} allowed
                      </span>
                      {it.action === "EXITED" ? (
                        <Badge tone="info" size="sm">
                          <LogOut className="h-3 w-3" /> Exited the game · no charge
                        </Badge>
                      ) : it.action === "AUTHORIZED" ? (
                        <Badge tone="warn" size="sm">
                          Said all players are authorized · {usd(it.feeCents)} if not
                        </Badge>
                      ) : (
                        <Badge tone="warn" size="sm">
                          Continued · {it.extraGuests} unauthorized · {usd(it.feeCents)}
                        </Badge>
                      )}
                      <Badge tone={it.screen === "ROUND" ? "danger" : "muted"} size="sm">
                        {it.screen === "ROUND" ? "Caught mid-round" : "Caught at match setup"}
                      </Badge>
                      {it.hasImage ? (
                        <Badge tone="info" size="sm">
                          <Camera className="h-3 w-3" /> Screenshot
                        </Badge>
                      ) : (
                        <Badge tone="muted" size="sm">No screenshot</Badge>
                      )}
                      {it.reviewedAt ? (
                        <Badge tone="success" size="sm">
                          <Check className="h-3 w-3" /> Reviewed
                        </Badge>
                      ) : (
                        <Badge tone="muted" size="sm">Needs review</Badge>
                      )}
                    </div>
                    <div className="mt-1 text-apple-xs text-apple-text-secondary">
                      {it.action === "EXITED" ? "Exited" : it.action === "AUTHORIZED" ? "Asked for a manual review" : "Acknowledged"} {fmt(it.acknowledgedAt, tz, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" })}
                      {it.booking ? (
                        <>
                          {" · "}
                          {it.member ? (
                            <Link href={adminRoutes.loc.members.detail(it.location.slug, it.member.id)} className="font-medium text-apple-blue hover:underline">
                              {it.booking.name}
                            </Link>
                          ) : (
                            <span className="font-medium text-apple-text">{it.booking.name}</span>
                          )}
                          {" · "}reservation {fmt(it.booking.start, tz, { hour: "numeric", minute: "2-digit" })}–{fmt(it.booking.end, tz, { hour: "numeric", minute: "2-digit" })}
                          {" · "}{it.booking.phone}
                        </>
                      ) : (
                        " · no reservation matched"
                      )}
                    </div>
                  </div>
                  <Button variant="secondary" size="sm" iconLeft={<ClipboardCheck className="h-4 w-4" />} onClick={() => setOpen(isOpen ? null : it.id)}>
                    {isOpen ? "Hide" : it.reviewedAt ? "Review" : "Review…"}
                  </Button>
                </div>

                {isOpen && (
                  <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                    <Screenshot item={it} />
                    <div className="space-y-2">
                      <Textarea
                        label="Review notes"
                        rows={4}
                        value={notes[it.id] ?? it.reviewNotes ?? ""}
                        onChange={(e) => setNotes((n) => ({ ...n, [it.id]: e.target.value }))}
                        placeholder={it.action === "EXITED" ? "e.g. Spoke with the member; group left after the warning." : it.action === "AUTHORIZED" ? "e.g. The screenshot shows two players; the kiosk miscounted. No charge." : "e.g. Charged $100 to card on file."}
                      />
                      <Button size="sm" onClick={() => void review(it.id)} loading={busy === "review" + it.id} iconLeft={<Check className="h-4 w-4" />}>
                        {it.reviewedAt ? "Update review" : "Mark reviewed"}
                      </Button>
                      {it.action !== "EXITED" && (
                        <p className="text-apple-xs text-apple-text-tertiary">
                          Charging the {usd(it.feeCents)} is a manual step for now: open the member and add a one-off charge from Billing.
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
