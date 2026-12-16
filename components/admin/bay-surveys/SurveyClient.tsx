"use client";

/**
 * Notifications -> Surveys: what groups reported about their bay when they signed in
 * at the kiosk (is it clean, was anything left behind, does everything work).
 *
 * A survey with an answer that needs an action is flagged: Cleaning, Left
 * behind, Damage. It stays under "Needs action" until someone marks it handled.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ClipboardList, Package, RefreshCw, RotateCcw, Sparkles, Wrench } from "lucide-react";
import { Badge, Button, Card, CardHeader, EmptyState, Textarea, useToast } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import type { SurveyFlagKind } from "@/lib/bay-check";
import type { BaySurveyItem, SurveyText } from "@/services/bay-check.service";

function fmt(iso: string, tz: string, opts: Intl.DateTimeFormatOptions) {
  try {
    return new Date(iso).toLocaleString("en-US", { timeZone: tz, ...opts });
  } catch {
    return new Date(iso).toLocaleString("en-US", opts);
  }
}
const time = (iso: string, tz: string) => fmt(iso, tz, { hour: "numeric", minute: "2-digit" });
const dayTime = (iso: string, tz: string) => fmt(iso, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const FLAG: Record<SurveyFlagKind, { tone: "warn" | "info" | "danger"; icon: React.ReactNode }> = {
  CLEANING: { tone: "warn", icon: <Sparkles className="h-3 w-3" /> },
  LEFT_BEHIND: { tone: "info", icon: <Package className="h-3 w-3" /> },
  DAMAGE: { tone: "danger", icon: <Wrench className="h-3 w-3" /> },
};

type Person = BaySurveyItem["reporter"];

function PersonName({ person }: { person: Person }) {
  if (person.member) {
    return (
      <Link href={adminRoutes.loc.members.detail(person.member.slug, person.member.id)} className="font-medium text-apple-blue hover:underline">
        {person.name}
      </Link>
    );
  }
  return <span className="font-medium text-apple-text">{person.name}</span>;
}

/** What became of the text to the group that had the bay before. */
function textLine(t: SurveyText | undefined, tz: string, hasPrevious: boolean): string {
  if (!t) return "";
  if (t.status === "sent") return `They were texted about it at ${time(t.at!, tz)}.`;
  if (t.status === "failed") return `A text to them was tried at ${time(t.at!, tz)} and did not go through.`;
  if (t.status === "waiting") return t.at ? `A text to them is waiting to go out at ${dayTime(t.at, tz)}.` : "A text to them is waiting to go out.";
  return hasPrevious ? "They were not texted about it." : "";
}

export function SurveyClient({
  initialItems,
  focusId,
  showLocation,
}: {
  initialItems: BaySurveyItem[];
  focusId: string | null;
  /** Name the club on every survey: the admin looks after more than one. */
  showLocation: boolean;
}) {
  const [items, setItems] = useState<BaySurveyItem[]>(initialItems);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(focusId);
  const flagged = useMemo(() => items.filter((i) => i.flags.length > 0), [items]);
  const waiting = useMemo(() => flagged.filter((i) => !i.handledAt), [flagged]);
  // Start on what still needs someone, unless the link that brought us here points elsewhere.
  const [view, setView] = useState<"open" | "flagged" | "all">(() => {
    const focused = focusId ? initialItems.find((i) => i.id === focusId) : undefined;
    if (focused) return !focused.flags.length ? "all" : focused.handledAt ? "flagged" : "open";
    return initialItems.some((i) => i.flags.length > 0 && !i.handledAt) ? "open" : "all";
  });
  const { toast } = useToast();
  const router = useRouter();
  const focusRef = useRef<HTMLLIElement | null>(null);

  useEffect(() => {
    if (focusId && focusRef.current) focusRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusId]);

  async function refresh() {
    setBusy("refresh");
    try {
      const r = await fetch("/api/admin/bay-surveys", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Failed to load");
      setItems(j.items as BaySurveyItem[]);
    } catch (e) {
      toast({ tone: "error", title: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function act(id: string, action: "handle" | "reopen") {
    setBusy(action + id);
    try {
      const r = await fetch("/api/admin/bay-surveys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action, note: notes[id] ?? "" }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Failed");
      toast({ tone: "success", title: action === "handle" ? "Marked handled" : "Back under Needs action" });
      if (action === "handle") setOpen(null);
      await refresh();
      router.refresh(); // the figures above the list and the count on the tab
    } catch (e) {
      toast({ tone: "error", title: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const shown = view === "open" ? waiting : view === "flagged" ? flagged : items;
  const tabs = [
    { key: "open" as const, label: `Needs action (${waiting.length})` },
    { key: "flagged" as const, label: `All flagged (${flagged.length})` },
    { key: "all" as const, label: `All surveys (${items.length})` },
  ];

  return (
    <Card>
      <CardHeader
        title={waiting.length ? `${waiting.length} survey${waiting.length === 1 ? "" : "s"} need${waiting.length === 1 ? "s" : ""} action` : "Nothing needs action"}
        subtitle={
          items.length === 0
            ? "No surveys have been completed yet."
            : `${items.length} survey${items.length === 1 ? "" : "s"} completed, ${flagged.length} of them flagged.`
        }
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="inline-flex rounded-apple-sm border border-apple-border p-0.5" role="group" aria-label="Which surveys to show">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setView(t.key)}
                  aria-pressed={view === t.key}
                  className={`rounded-[6px] px-3 py-1 text-apple-xs font-medium ${view === t.key ? "bg-apple-text text-white" : "text-apple-text-secondary hover:text-apple-text"}`}
                >
                  {t.label}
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
        <div className="mt-4">
          <EmptyState
            icon={<ClipboardList className="h-6 w-6" />}
            title="No surveys yet"
            description="After signing in at a bay, the group is asked whether the bay is clean, whether anything was left behind, and whether everything works. Their answers show up here. Bays ask once their kiosk is on version 1.5.7 or later."
          />
        </div>
      ) : shown.length === 0 ? (
        <div className="mt-4">
          <EmptyState
            icon={<Check className="h-6 w-6" />}
            title={view === "open" ? "Nothing is waiting for anyone" : "No flagged surveys"}
            description={view === "open" ? "Every flagged survey has been marked handled. Choose All flagged to see them." : "No group has reported a bay that was dirty, something left behind, or something not working."}
          />
        </div>
      ) : (
        <ul className="mt-4 divide-y divide-apple-border">
          {shown.map((it) => {
            const tz = it.location.timezone;
            const focused = focusId === it.id;
            const isOpen = open === it.id;
            const needs = it.flags.length > 0 && !it.handledAt;
            return (
              <li key={it.id} ref={focused ? focusRef : undefined} className={`py-4 ${focused ? "-mx-3 rounded-apple bg-apple-orange/5 px-3" : ""}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-apple-sm font-semibold text-apple-text">
                        {showLocation ? `${it.location.name} · ` : ""}Bay {it.bayNumber}
                      </span>
                      {it.flags.length === 0 ? (
                        <Badge tone="success" size="sm">
                          <Check className="h-3 w-3" /> All good
                        </Badge>
                      ) : (
                        it.flags.map((f) => (
                          <Badge key={f.kind} tone={FLAG[f.kind].tone} size="sm">
                            {FLAG[f.kind].icon} {f.label}
                          </Badge>
                        ))
                      )}
                      {it.flags.length > 0 &&
                        (it.handledAt ? (
                          <Badge tone="success" size="sm">
                            <Check className="h-3 w-3" /> Handled
                          </Badge>
                        ) : (
                          <Badge tone="muted" size="sm">Needs action</Badge>
                        ))}
                    </div>
                    <div className="mt-1 text-apple-xs text-apple-text-secondary">
                      {dayTime(it.createdAt, tz)} · reported by <PersonName person={it.reporter} />
                      {it.reporter.start && it.reporter.end ? ` · reservation ${time(it.reporter.start, tz)}–${time(it.reporter.end, tz)}` : ""}
                      {it.reporter.phone ? ` · ${it.reporter.phone}` : ""}
                    </div>

                    {it.flags.length > 0 && (
                      <dl className="mt-3 space-y-2">
                        {it.flags.map((f) => {
                          const t = it.texts.find((x) => x.kind === f.kind);
                          return (
                            <div key={f.kind} className="text-apple-sm">
                              <dt className="inline font-medium text-apple-text">{f.label}: </dt>
                              <dd className="inline text-apple-text">{f.detail}</dd>
                              {f.kind !== "DAMAGE" && (
                                <dd className="mt-0.5 text-apple-xs text-apple-text-secondary">
                                  {it.previous ? (
                                    <>
                                      The group before was <PersonName person={it.previous} />
                                      {it.previous.end ? `, who finished at ${time(it.previous.end, tz)}` : ""}
                                      {it.previous.phone ? ` (${it.previous.phone})` : ""}. {textLine(t, tz, true)}
                                    </>
                                  ) : (
                                    "We could not tell who had the bay before, so nobody was texted."
                                  )}
                                </dd>
                              )}
                            </div>
                          );
                        })}
                      </dl>
                    )}

                    {it.handledAt && (
                      <p className="mt-3 text-apple-xs text-apple-text-secondary">
                        Handled by {it.handledBy ?? "an admin"} on {dayTime(it.handledAt, tz)}
                        {it.handledNote ? `: ${it.handledNote}` : "."}
                      </p>
                    )}
                  </div>

                  {needs ? (
                    <Button variant={isOpen ? "secondary" : "primary"} size="sm" iconLeft={<Check className="h-4 w-4" />} onClick={() => setOpen(isOpen ? null : it.id)}>
                      {isOpen ? "Cancel" : "Mark handled…"}
                    </Button>
                  ) : it.handledAt ? (
                    <Button variant="secondary" size="sm" iconLeft={<RotateCcw className="h-4 w-4" />} onClick={() => void act(it.id, "reopen")} loading={busy === "reopen" + it.id}>
                      Reopen
                    </Button>
                  ) : null}
                </div>

                {needs && isOpen && (
                  <div className="mt-3 max-w-xl space-y-2">
                    <Textarea
                      label="What was done (optional)"
                      rows={2}
                      value={notes[it.id] ?? ""}
                      onChange={(e) => setNotes((n) => ({ ...n, [it.id]: e.target.value }))}
                      placeholder={
                        it.flags.some((f) => f.kind === "DAMAGE")
                          ? "e.g. Projector restarted, working again."
                          : it.flags.some((f) => f.kind === "LEFT_BEHIND")
                            ? "e.g. Headphones are in the lost and found box."
                            : "e.g. Bay cleaned at 4 PM."
                      }
                    />
                    <Button size="sm" onClick={() => void act(it.id, "handle")} loading={busy === "handle" + it.id} iconLeft={<Check className="h-4 w-4" />}>
                      Mark handled
                    </Button>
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
