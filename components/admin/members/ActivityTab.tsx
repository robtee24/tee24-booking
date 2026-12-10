"use client";

import React from "react";
import { CalendarDays, DoorOpen, Footprints, History } from "lucide-react";
import { Button, Card, EmptyState } from "@/components/ui";
import { ErrorBanner, LoadingRows, api, errMsg, fmtTime } from "./shared";

type Kind = "check-in" | "reservation" | "door";
type Filter = "all" | Kind;
type Item = { id: string; kind: Kind; at: string; title: string; details: string[]; location: string | null; tone: "default" | "muted" | "warn" };
type Page = { items: Item[]; nextBefore: string | null; totals: { checkIns: number; reservations: number; doorUnlocks: number } };

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All activity" },
  { key: "check-in", label: "Check-ins" },
  { key: "reservation", label: "Reservations" },
  { key: "door", label: "Door unlocks" },
];

const ICONS: Record<Kind, { icon: React.ReactNode; className: string }> = {
  "check-in": { icon: <Footprints className="h-4 w-4" />, className: "bg-apple-green/10 text-apple-green" },
  reservation: { icon: <CalendarDays className="h-4 w-4" />, className: "bg-apple-blue/10 text-apple-blue" },
  door: { icon: <DoorOpen className="h-4 w-4" />, className: "bg-apple-fill-secondary text-apple-text-secondary" },
};

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
}

export function ActivityTab({ memberId }: { memberId: string }) {
  const [filter, setFilter] = React.useState<Filter>("all");
  const [attempt, setAttempt] = React.useState(0);
  // What is on screen belongs to one (filter, attempt) view; anything else means "still loading".
  const view = `${filter}:${attempt}`;
  const [loaded, setLoaded] = React.useState<{ view: string; items: Item[]; totals: Page["totals"]; nextBefore: string | null } | null>(null);
  const [failed, setFailed] = React.useState<{ view: string; message: string } | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);

  const fetchPage = React.useCallback(
    (before: string | null) => {
      const qs = new URLSearchParams({ filter, limit: "50" });
      if (before) qs.set("before", before);
      return api<Page>(`/api/admin/members/${memberId}/activity?${qs}`);
    },
    [memberId, filter],
  );

  React.useEffect(() => {
    let stale = false;
    fetchPage(null)
      .then((page) => { if (!stale) setLoaded({ view, ...page }); })
      .catch((e) => { if (!stale) setFailed({ view, message: errMsg(e) }); });
    return () => { stale = true; };
  }, [fetchPage, view]);

  const current = loaded?.view === view ? loaded : null;
  const error = failed?.view === view ? failed.message : null;
  const items = current?.items ?? null;
  const totals = (current ?? loaded)?.totals ?? null;
  const nextBefore = current?.nextBefore ?? null;

  async function loadMore() {
    if (!current?.nextBefore) return;
    setLoadingMore(true);
    try {
      const page = await fetchPage(current.nextBefore);
      setLoaded((prev) => {
        if (!prev || prev.view !== view) return prev;
        const seen = new Set(prev.items.map((i) => i.id));
        return { view, items: [...prev.items, ...page.items.filter((i) => !seen.has(i.id))], totals: page.totals, nextBefore: page.nextBefore };
      });
    } catch (e) {
      setFailed({ view, message: errMsg(e) });
    } finally {
      setLoadingMore(false);
    }
  }

  const groups = React.useMemo(() => {
    const out: { day: string; items: Item[] }[] = [];
    for (const it of items ?? []) {
      const day = dayLabel(it.at);
      const last = out[out.length - 1];
      if (last && last.day === day) last.items.push(it);
      else out.push({ day, items: [it] });
    }
    return out;
  }, [items]);

  return (
    <div className="space-y-4">
      <h2 className="text-apple-lg font-semibold text-apple-text">Activity</h2>

      <div className="grid grid-cols-3 gap-3">
        <Stat label="Check-ins" value={totals?.checkIns} />
        <Stat label="Reservations" value={totals?.reservations} />
        <Stat label="Door unlocks" value={totals?.doorUnlocks} />
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Activity type">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            role="tab"
            aria-selected={filter === f.key}
            onClick={() => setFilter(f.key)}
            className={[
              "rounded-full border px-3 py-1.5 text-apple-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30",
              filter === f.key ? "border-apple-blue bg-apple-blue text-white" : "border-apple-border bg-apple-fill-secondary text-apple-text-secondary hover:text-apple-text",
            ].join(" ")}
          >
            {f.label}
          </button>
        ))}
      </div>

      {error ? (
        <ErrorBanner message={error} onRetry={() => setAttempt((n) => n + 1)} />
      ) : !items ? (
        <LoadingRows n={5} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<History className="h-5 w-5" />}
          title="Nothing here yet"
          description={filter === "all" ? "Check-ins, reservations and door unlocks will show up here as they happen." : "No activity of this type for this member."}
        />
      ) : (
        <>
          {groups.map((g) => (
            <section key={g.day} className="space-y-2">
              <h3 className="text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">{g.day}</h3>
              <Card>
                <ul className="divide-y divide-apple-divider">
                  {g.items.map((it) => (
                    <li key={it.id} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
                      <span className={["mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full", it.tone === "warn" ? "bg-apple-orange/10 text-apple-orange" : ICONS[it.kind].className].join(" ")}>
                        {ICONS[it.kind].icon}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className={["text-apple-sm font-medium", it.tone === "muted" ? "text-apple-text-secondary" : it.tone === "warn" ? "text-apple-orange" : "text-apple-text"].join(" ")}>{it.title}</div>
                        <div className="text-apple-xs text-apple-text-secondary">{[...it.details, ...(it.location ? [it.location] : [])].join(" · ")}</div>
                      </div>
                      <time dateTime={it.at} className="shrink-0 pt-0.5 text-apple-xs tabular-nums text-apple-text-tertiary">{fmtTime(it.at)}</time>
                    </li>
                  ))}
                </ul>
              </Card>
            </section>
          ))}
          {nextBefore ? (
            <div className="flex justify-center">
              <Button variant="secondary" loading={loadingMore} onClick={loadMore}>Show older activity</Button>
            </div>
          ) : (
            <p className="text-center text-apple-xs text-apple-text-tertiary">That&rsquo;s everything on file for this member.</p>
          )}
        </>
      )}

      <p className="text-apple-xs text-apple-text-tertiary">
        Reservations made without signing in are matched by the member&rsquo;s email or phone number. For older visits only the first and most recent door unlock were kept; every unlock is listed going forward.
      </p>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | undefined }) {
  return (
    <Card>
      <div className="text-apple-xs uppercase tracking-wide text-apple-text-tertiary">{label}</div>
      <div className="mt-1 text-apple-xl font-semibold text-apple-text">{value == null ? "—" : value.toLocaleString()}</div>
    </Card>
  );
}
