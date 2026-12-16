"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, Download, FlaskConical, ListFilter, Mail, MessageSquare, RefreshCw, Search, Send, Square, UserMinus, Users, UserX } from "lucide-react";
import { Badge, Button, Card, CardHeader, Input, Modal, Textarea, useToast } from "@/components/ui";
import { MergeFieldChips, SegmentCounter } from "@/components/admin/marketing/shared";
import type { BroadcastSummary, OrgAudience, OrgMessageChannel, OrgMessageGroup, OrgRecipient, Reach } from "@/services/org-messaging.service";
import type { UsageTier } from "@/services/member-usage.service";
import { AGE_BANDS, CANCEL_BUCKETS, RULE_KEYS, UNKNOWN, US_STATES, describeRules, type AudienceRules, type RuleKey, type RuleMode } from "@/lib/audience-rules";
import { RemovePeople } from "./RemovePeople";

type Loc = { id: string; name: string; shortName: string; slug: string };
type Props = {
  locations: Loc[];
  tiers: { key: UsageTier; label: string; hint: string }[];
  windows: number[];
  mergeFields: string[];
  admin: { name: string | null; email: string | null; phone: string | null };
  comms: { emailEnabled: boolean; smsEnabled: boolean; bccEmail: string | null };
  canExport: boolean;
  pace: { size: number; minutes: number };
  initialBroadcasts: BroadcastSummary[];
};

const GROUPS: { key: OrgMessageGroup; label: string; hint: string; icon: React.ReactNode }[] = [
  { key: "MEMBERS", label: "Current members", hint: "Pick by how often they come in", icon: <Users className="h-4 w-4" /> },
  { key: "CANCELLED", label: "Cancelled members", hint: "Everyone who used to be a member", icon: <UserMinus className="h-4 w-4" /> },
  { key: "GUESTS", label: "Guests", hint: "Day-pass buyers and visitors who never joined", icon: <UserX className="h-4 w-4" /> },
];
const GROUP_LABEL: Record<OrgMessageGroup, string> = { MEMBERS: "Member", CANCELLED: "Cancelled", GUESTS: "Guest" };
const REACH_LABEL: Record<Reach, string> = { OK: "Will receive it", OPTED_OUT: "Taken off the list", NO_ADDRESS: "No address", DUPLICATE: "Same address as another", EXCLUDED: "Removed by you" };
const REACH_TONE: Record<Reach, "success" | "warn" | "muted" | "danger"> = { OK: "success", OPTED_OUT: "warn", NO_ADDRESS: "muted", DUPLICATE: "muted", EXCLUDED: "danger" };
const PAGE = 100;

/** One narrowing choice as it sits on the page: "ANY" means it is not used. */
type RuleChoice = { mode: RuleMode | "ANY"; values: string[] };
const NO_RULES: Record<RuleKey, RuleChoice> = { cancelled: { mode: "ANY", values: [] }, state: { mode: "ANY", values: [] }, age: { mode: "ANY", values: [] }, league: { mode: "ANY", values: [] } };
const RULE_MODES: { key: RuleChoice["mode"]; label: string }[] = [{ key: "ANY", label: "Everyone" }, { key: "ONLY", label: "Only" }, { key: "EXCEPT", label: "Leave out" }];
type RuleOption = { value: string; label: string; count: number; title?: string };

async function post<T>(path: string, json: unknown, method: "POST" | "GET" = "POST"): Promise<T> {
  const res = await fetch(path, { method, cache: "no-store", headers: method === "POST" ? { "Content-Type": "application/json" } : undefined, body: method === "POST" ? JSON.stringify(json) : undefined });
  const text = await res.text();
  let data: { error?: string } | null = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text.slice(0, 200) };
  }
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

const n = (v: number) => v.toLocaleString("en-US");
const people = (v: number) => `${n(v)} ${v === 1 ? "person" : "people"}`;
const monthYear = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function Chip({ selected, onClick, children, disabled }: { selected: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button type="button" aria-pressed={selected} disabled={disabled} onClick={onClick} className={`rounded-full border px-3 py-1.5 text-apple-xs font-medium transition-colors disabled:opacity-50 ${selected ? "border-apple-blue bg-apple-blue text-white" : "border-apple-border bg-white text-apple-text-secondary hover:bg-apple-fill-secondary"}`}>
      {children}
    </button>
  );
}

/** One way to narrow the list: everyone, only the values picked, or everyone but the values picked. */
function RuleRow({ title, hint, choice, options, emptyText, onMode, onToggle }: { title: string; hint: string; choice: RuleChoice; options: RuleOption[]; emptyText: string; onMode: (m: RuleChoice["mode"]) => void; onToggle: (value: string) => void }) {
  const on = choice.mode !== "ANY";
  return (
    <div className="py-3 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="text-apple-sm font-medium text-apple-text">{title}</div>
          <div className="text-[11px] text-apple-text-tertiary">{hint}</div>
        </div>
        <div className="inline-flex shrink-0 rounded-apple-pill bg-white p-0.5 ring-1 ring-apple-border" role="group" aria-label={title}>
          {RULE_MODES.map((m) => (
            <button key={m.key} type="button" aria-pressed={choice.mode === m.key} onClick={() => onMode(m.key)} className={`rounded-apple-pill px-3 py-1.5 text-apple-xs font-medium transition-colors ${choice.mode === m.key ? (m.key === "EXCEPT" ? "bg-apple-orange text-white" : m.key === "ONLY" ? "bg-apple-blue text-white" : "bg-apple-fill-secondary text-apple-text") : "text-apple-text-secondary hover:text-apple-text"}`}>
              {m.label}
            </button>
          ))}
        </div>
      </div>
      {on && (
        <div className="mt-2.5">
          {options.length === 0 ? (
            <p className="text-apple-xs text-apple-text-secondary">{emptyText}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {options.map((o) => {
                const picked = choice.values.includes(o.value);
                const tone = choice.mode === "EXCEPT" ? "border-apple-orange bg-apple-orange text-white" : "border-apple-blue bg-apple-blue text-white";
                return (
                  <button key={o.value} type="button" title={o.title} aria-pressed={picked} onClick={() => onToggle(o.value)} className={`rounded-full border px-3 py-1.5 text-apple-xs font-medium transition-colors ${picked ? tone : "border-apple-border bg-white text-apple-text-secondary hover:bg-apple-fill-secondary"}`}>
                    {o.label} <span className={`tabular-nums ${picked ? "opacity-80" : "text-apple-text-tertiary"}`}>· {n(o.count)}</span>
                  </button>
                );
              })}
            </div>
          )}
          {options.length > 0 && choice.values.length === 0 && <p className="mt-1.5 text-[11px] text-apple-text-tertiary">Pick one or more to {choice.mode === "ONLY" ? "keep only those people" : "leave those people out"}. Until you do, nothing changes.</p>}
        </div>
      )}
    </div>
  );
}

export function OrgMessagingClient({ locations, tiers, windows, mergeFields, admin, comms, canExport, pace, initialBroadcasts }: Props) {
  const { toast } = useToast();
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  // Who
  const [locationIds, setLocationIds] = useState<string[]>(locations.map((l) => l.id));
  const [groups, setGroups] = useState<OrgMessageGroup[]>(["MEMBERS"]);
  const [tierKeys, setTierKeys] = useState<UsageTier[]>(tiers.map((t) => t.key));
  const [windowDays, setWindowDays] = useState<number>(windows[0] ?? 30);
  const [includeFrozen, setIncludeFrozen] = useState(false);
  const [ruleChoices, setRuleChoices] = useState<Record<RuleKey, RuleChoice>>(NO_RULES);
  const [excludeIds, setExcludeIds] = useState<string[]>([]);
  // Bumped when someone is taken off the list or added back, so the list below is rebuilt.
  const [listVersion, setListVersion] = useState(0);
  const [removing, setRemoving] = useState(false);
  // What
  const [channel, setChannel] = useState<OrgMessageChannel>("EMAIL");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [schedule, setSchedule] = useState(false);
  const [scheduledFor, setScheduledFor] = useState("");
  // Results
  const [audience, setAudience] = useState<OrgAudience | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sampleIndex, setSampleIndex] = useState(0);
  const [renderedRaw, setRenderedRaw] = useState<{ name: string; subject: string | null; body: string } | null>(null);
  const [busy, setBusy] = useState<"test" | "send" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [broadcasts, setBroadcasts] = useState(initialBroadcasts);
  // The list
  const [search, setSearch] = useState("");
  const [reachFilter, setReachFilter] = useState<Reach | "ALL">("ALL");
  const [shown, setShown] = useState(PAGE);

  // The narrowing that is really in force: a choice with nothing picked does nothing, and
  // "when they cancelled" only exists while cancelled members are on the list.
  const rules = useMemo(() => {
    const out: AudienceRules = {};
    for (const key of RULE_KEYS) {
      const c = ruleChoices[key];
      if (c.mode === "ANY" || c.values.length === 0 || (key === "cancelled" && !groups.includes("CANCELLED"))) continue;
      out[key] = { mode: c.mode, values: c.values };
    }
    return out;
  }, [ruleChoices, groups]);
  const filter = useMemo(() => ({ locationIds, groups, tiers: tierKeys, windowDays, includeFrozen, channel, rules }), [locationIds, groups, tierKeys, windowDays, includeFrozen, channel, rules]);
  const filterKey = JSON.stringify(filter);
  const excludeKey = excludeIds.join(",");

  // Rebuild the list whenever the choices change. Nothing is sent by this.
  useEffect(() => {
    let stale = false;
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await post<OrgAudience>("/api/admin/org-messaging/audience", { ...JSON.parse(filterKey), excludeIds: excludeKey ? excludeKey.split(",") : [] });
        if (stale) return;
        setAudience(res);
        setLoadError(null);
      } catch (e) {
        if (!stale) setLoadError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!stale) setLoading(false);
      }
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [filterKey, excludeKey, listVersion]);

  const recipients = useMemo(() => audience?.recipients ?? [], [audience]);
  const receiving = useMemo(() => recipients.filter((r) => r.reach === "OK"), [recipients]);
  const counts = audience?.counts;
  const willSend = counts?.willSend ?? 0;
  const sample = receiving.length ? receiving[Math.min(sampleIndex, receiving.length - 1)] : null;
  const sampleId = sample?.id ?? null;

  // An empty message has no preview, whatever was last drawn.
  const rendered = body.trim() ? renderedRaw : null;

  // What the message looks like for one real person on the list.
  useEffect(() => {
    if (!body.trim()) return;
    let stale = false;
    const t = setTimeout(async () => {
      try {
        const res = await post<{ name: string; subject: string | null; body: string }>("/api/admin/org-messaging/render", { channel, subject, body, memberId: sampleId });
        if (!stale) setRenderedRaw(res);
      } catch {
        /* the preview is a convenience; sending does not depend on it */
      }
    }, 500);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [channel, subject, body, sampleId]);

  const refreshBroadcasts = useCallback(async () => {
    try {
      const res = await post<{ items: BroadcastSummary[] }>("/api/admin/org-messaging/broadcasts", null, "GET");
      setBroadcasts(res.items);
    } catch {
      /* keep what is on screen */
    }
  }, []);

  // While something is still going out, keep the progress up to date.
  const anyWaiting = broadcasts.some((b) => b.progress.waiting > 0);
  useEffect(() => {
    if (!anyWaiting) return;
    const t = setInterval(refreshBroadcasts, 30_000);
    return () => clearInterval(t);
  }, [anyWaiting, refreshBroadcasts]);

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  // What can be picked for each way of narrowing, with how many people in the chosen groups have it.
  const facets = counts?.facets;
  const leagueOptions = useMemo(() => facets?.league ?? [], [facets]);
  const leagueName = useCallback((key: string) => leagueOptions.find((l) => l.key === key)?.label ?? "a league", [leagueOptions]);
  const ruleOptions = useMemo((): Record<RuleKey, RuleOption[]> => {
    const withUnknown = (list: RuleOption[], counted: Record<string, number> | undefined, label: string) => (counted?.[UNKNOWN] ? [...list, { value: UNKNOWN, label, count: counted[UNKNOWN] }] : list);
    const states = Object.entries(facets?.state ?? {}).filter(([code]) => code !== UNKNOWN).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return {
      cancelled: withUnknown(CANCEL_BUCKETS.map((b) => ({ value: b.key, label: b.label, count: facets?.cancelled[b.key] ?? 0 })), facets?.cancelled, "No date on file"),
      state: withUnknown(states.map(([code, count]) => ({ value: code, label: code, count, title: US_STATES[code] })), facets?.state, "Not on file"),
      age: withUnknown(AGE_BANDS.map((b) => ({ value: b.key, label: b.label, count: facets?.age[b.key] ?? 0 })), facets?.age, "Not on file"),
      league: leagueOptions.map((l) => ({ value: l.key, label: l.past ? l.label : `${l.label} (running now)`, count: l.count })),
    };
  }, [facets, leagueOptions]);
  const setRuleMode = (key: RuleKey, mode: RuleChoice["mode"]) =>
    setRuleChoices((v) => {
      // Asking about leagues starts with the past ones picked, which is the usual question.
      const values = key === "league" && mode !== "ANY" && v.league.values.length === 0 ? leagueOptions.filter((l) => l.past).map((l) => l.key) : v[key].values;
      return { ...v, [key]: { mode, values } };
    });
  const toggleRuleValue = (key: RuleKey, value: string) => setRuleChoices((v) => ({ ...v, [key]: { ...v[key], values: toggle(v[key].values, value) } }));
  const ruleLines = useMemo(() => describeRules(rules, leagueName), [rules, leagueName]);
  const rulesInUse = RULE_KEYS.filter((k) => ruleChoices[k].mode !== "ANY" && (k !== "cancelled" || groups.includes("CANCELLED"))).length;
  const locName = (id: string) => locations.find((l) => l.id === id)?.shortName ?? "";
  const isEmail = channel === "EMAIL";
  const channelOff = isEmail ? !comms.emailEnabled : !comms.smsEnabled;
  const myAddress = isEmail ? admin.email : admin.phone;
  const ready = !!body.trim() && (!isEmail || !!subject.trim()) && (!schedule || !!scheduledFor) && willSend > 0 && !loading;
  const minutes = Math.max(pace.minutes, Math.ceil(willSend / pace.size) * pace.minutes);
  const noun = isEmail ? "email" : "text";

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return recipients.filter((r) => (reachFilter === "ALL" || r.reach === reachFilter) && (!q || r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q) || r.phone.includes(q)));
  }, [recipients, search, reachFilter]);

  async function sendTest() {
    setBusy("test");
    try {
      const res = await post<{ ok: boolean; error?: string; to?: string; dryRun?: boolean }>("/api/admin/org-messaging/test", { channel, subject, body, sampleMemberId: sampleId });
      toast({ tone: "success", title: res.dryRun ? "Preview logged (sending is switched off here)" : "Preview sent to you", description: `${res.to ?? myAddress ?? ""}${sample ? ` · filled in as ${sample.name}` : ""}` });
    } catch (e) {
      toast({ tone: "error", title: "The preview could not be sent", description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  }

  async function send() {
    setBusy("send");
    try {
      const res = await post<{ queued: number; estimateMinutes: number; startsAt: string }>("/api/admin/org-messaging/send", {
        audience: { ...filter, excludeIds },
        subject,
        body,
        scheduledFor: schedule && scheduledFor ? new Date(scheduledFor).toISOString() : null,
        expected: willSend,
      });
      setConfirming(false);
      toast({ tone: "success", title: `${n(res.queued)} ${noun}${res.queued === 1 ? "" : "s"} on the way`, description: schedule ? `Sending starts ${when(res.startsAt)}.` : `Sending has started and should finish in about ${res.estimateMinutes} minutes. Progress shows under Recent broadcasts.` });
      setSubject("");
      setBody("");
      setExcludeIds([]);
      setRuleChoices(NO_RULES);
      setSchedule(false);
      setScheduledFor("");
      await refreshBroadcasts();
    } catch (e) {
      toast({ tone: "error", title: "Nothing was sent", description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  }

  /** The people unticked for this message come off this kind of message for good. */
  async function removeForGood() {
    const count = excludeIds.length;
    if (!window.confirm(`Take ${people(count)} off ${isEmail ? "email" : "texts"} for good?\n\nThey will be left out of every ${noun} you send from here until you add them back under "Remove people from messages".`)) return;
    setRemoving(true);
    try {
      await post("/api/admin/org-messaging/list", { action: "remove", channels: [channel], memberIds: excludeIds });
      toast({ tone: "success", title: `${people(count)} taken off ${isEmail ? "email" : "texts"}` });
      setExcludeIds([]);
      setListVersion((v) => v + 1);
    } catch (e) {
      toast({ tone: "error", title: "Nothing was changed", description: e instanceof Error ? e.message : String(e) });
    } finally {
      setRemoving(false);
    }
  }

  async function stop(b: BroadcastSummary) {
    if (!window.confirm(`Stop this broadcast? The ${n(b.progress.waiting)} messages that have not gone out yet will not be sent. Messages already sent cannot be taken back.`)) return;
    try {
      const res = await post<{ stopped: number }>("/api/admin/org-messaging/broadcasts", { action: "stop", batchAt: b.batchAt });
      toast({ tone: "success", title: `Stopped. ${n(res.stopped)} messages were not sent.` });
      await refreshBroadcasts();
    } catch (e) {
      toast({ tone: "error", title: "Could not stop it", description: e instanceof Error ? e.message : String(e) });
    }
  }

  function downloadCsv() {
    const cell = (v: string | number | null) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["Name", "Email", "Phone", "Location", "Group", "Usage", `Visits (${windowDays} days)`, "Last visit", "Home state", "Age", "Cancelled on", "Leagues", "Status"];
    const lines = recipients.map((r) => [r.name, r.email, r.phone, locName(r.locationId), GROUP_LABEL[r.group], r.tier ? tiers.find((t) => t.key === r.tier)?.label ?? "" : "", r.visits ?? "", r.lastVisitAt ? r.lastVisitAt.slice(0, 10) : "", r.state ?? "", r.age ?? "", r.cancelledAt ? r.cancelledAt.slice(0, 10) : "", r.leagues.map(leagueName).join("; "), REACH_LABEL[r.reach]].map(cell).join(","));
    const blob = new Blob([[head.map(cell).join(","), ...lines].join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `tee24-message-list-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Earliest time the "send later" picker offers: ten minutes after the page was opened, in the admin's own time zone.
  const [minDateTime] = useState(() => new Date(Date.now() + 10 * 60_000 - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
  const groupSummary = groups.map((g) => (g === "MEMBERS" ? (tierKeys.length === tiers.length ? "all current members" : `${tierKeys.map((k) => tiers.find((t) => t.key === k)?.label.toLowerCase()).join(", ")} members`) : g === "CANCELLED" ? "cancelled members" : "guests")).join(" + ");

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {/* ── Who ── */}
          <Card>
            <CardHeader title="1. Who gets it" subtitle="Pick one group or several. The list on the right updates as you choose." />

            {locations.length > 1 && (
              <div className="mt-4">
                <div className="mb-1.5 text-apple-xs font-medium text-apple-text-secondary">Locations</div>
                <div className="flex flex-wrap gap-1.5">
                  {locations.map((l) => (
                    <Chip key={l.id} selected={locationIds.includes(l.id)} onClick={() => setLocationIds((v) => toggle(v, l.id))}>
                      {l.shortName}{counts?.byLocation[l.id] ? ` · ${n(counts.byLocation[l.id].willSend)}` : ""}
                    </Chip>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              {GROUPS.map((g) => {
                const on = groups.includes(g.key);
                const c = counts?.byGroup[g.key];
                return (
                  <button key={g.key} type="button" aria-pressed={on} onClick={() => setGroups((v) => toggle(v, g.key))} className={`rounded-apple border p-3 text-left transition-colors ${on ? "border-apple-blue bg-apple-blue/5" : "border-apple-border bg-white hover:bg-apple-fill-secondary"}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className={`flex items-center gap-2 text-apple-sm font-semibold ${on ? "text-apple-blue" : "text-apple-text"}`}>{g.icon}{g.label}</span>
                      <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${on ? "border-apple-blue bg-apple-blue text-white" : "border-apple-border"}`}>{on ? "✓" : ""}</span>
                    </div>
                    <div className="mt-1 text-apple-xs text-apple-text-secondary">{g.hint}</div>
                    {on && c && <div className="mt-2 text-apple-xs tabular-nums text-apple-text-secondary"><span className="font-semibold text-apple-text">{n(c.willSend)}</span> will get it of {n(c.matched)} on file</div>}
                  </button>
                );
              })}
            </div>

            {groups.includes("MEMBERS") && (
              <div className="mt-4 rounded-apple bg-apple-fill-secondary p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-apple-xs font-medium text-apple-text-secondary">Current members, by how often they come in</div>
                  <div className="flex items-center gap-1.5 text-apple-xs text-apple-text-secondary">
                    Counted over the last
                    {windows.map((w) => (
                      <Chip key={w} selected={windowDays === w} onClick={() => setWindowDays(w)}>{w} days</Chip>
                    ))}
                  </div>
                </div>
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {tiers.map((t) => {
                    const on = tierKeys.includes(t.key);
                    return (
                      <button key={t.key} type="button" aria-pressed={on} onClick={() => setTierKeys((v) => toggle(v, t.key))} className={`rounded-apple-sm border bg-white p-2.5 text-left transition-colors ${on ? "border-apple-blue" : "border-apple-border opacity-70 hover:opacity-100"}`}>
                        <div className="flex items-baseline justify-between gap-2">
                          <span className={`text-apple-sm font-semibold ${on ? "text-apple-blue" : "text-apple-text"}`}>{t.label}</span>
                          <span className="text-apple-sm tabular-nums text-apple-text">{counts ? n(counts.tierSizes[t.key]) : "—"}</span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-apple-text-tertiary">{t.hint}</div>
                      </button>
                    );
                  })}
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-apple-xs text-apple-text-secondary">
                  <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={includeFrozen} onChange={(e) => setIncludeFrozen(e.target.checked)} /> Include members whose membership is frozen</label>
                  <button type="button" className="font-medium text-apple-blue hover:underline" onClick={() => setTierKeys(tierKeys.length === tiers.length ? [] : tiers.map((t) => t.key))}>{tierKeys.length === tiers.length ? "Clear all" : "Select all"}</button>
                </div>
              </div>
            )}

            {groups.length > 0 && (
              <div className="mt-4 rounded-apple bg-apple-fill-secondary p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-apple-xs font-medium text-apple-text-secondary"><ListFilter className="h-3.5 w-3.5" /> Narrow it down (optional)</div>
                  {rulesInUse > 0 && <button type="button" className="text-apple-xs font-medium text-apple-blue hover:underline" onClick={() => setRuleChoices(NO_RULES)}>Clear all</button>}
                </div>
                <p className="mt-1 text-[11px] text-apple-text-tertiary">Choose <strong className="font-semibold">Only</strong> to keep just the people you pick, or <strong className="font-semibold">Leave out</strong> to send to everyone but them. You can use several at once. The numbers are people in the groups above.</p>
                <div className="mt-3 divide-y divide-apple-divider">
                  {groups.includes("CANCELLED") && (
                    <RuleRow title="When they cancelled" hint="Cancelled members only. Current members and guests are not affected." choice={ruleChoices.cancelled} options={ruleOptions.cancelled} emptyText="No cancelled members here." onMode={(m) => setRuleMode("cancelled", m)} onToggle={(v) => toggleRuleValue("cancelled", v)} />
                  )}
                  <RuleRow title="Home state" hint="From the address on their account." choice={ruleChoices.state} options={ruleOptions.state} emptyText="Nobody in these groups has a home state on file." onMode={(m) => setRuleMode("state", m)} onToggle={(v) => toggleRuleValue("state", v)} />
                  <RuleRow title="Age" hint="From their date of birth, as of today." choice={ruleChoices.age} options={ruleOptions.age} emptyText="Nobody in these groups has a date of birth on file." onMode={(m) => setRuleMode("age", m)} onToggle={(v) => toggleRuleValue("age", v)} />
                  <RuleRow title="Played in a league" hint="People who joined a league, past or running now." choice={ruleChoices.league} options={ruleOptions.league} emptyText="Nobody in these groups has been in a league." onMode={(m) => setRuleMode("league", m)} onToggle={(v) => toggleRuleValue("league", v)} />
                </div>
              </div>
            )}
          </Card>

          {/* ── What ── */}
          <Card>
            <CardHeader title="2. The message" subtitle="Merge fields are filled in for each person when the message is sent." />
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-apple-pill bg-apple-fill-secondary p-0.5" role="group" aria-label="How to send it">
                {([["EMAIL", "Email", <Mail key="i" className="h-3.5 w-3.5" />], ["SMS", "Text message", <MessageSquare key="i" className="h-3.5 w-3.5" />]] as const).map(([key, label, icon]) => (
                  <button key={key} type="button" aria-pressed={channel === key} onClick={() => setChannel(key)} className={`inline-flex items-center gap-1.5 rounded-apple-pill px-3 py-1.5 text-apple-xs font-medium transition-colors ${channel === key ? "bg-white text-apple-text shadow-sm" : "text-apple-text-secondary hover:text-apple-text"}`}>
                    {icon}{label}
                  </button>
                ))}
              </div>
              {channelOff && <Badge tone="warn" size="sm">{isEmail ? "Email" : "Texting"} is switched off in Settings: messages will wait until it is switched back on</Badge>}
            </div>

            {!isEmail && (
              <p className="mt-3 rounded-apple-sm bg-apple-orange/10 p-2.5 text-apple-xs text-apple-text">
                Texts go to everyone on file except people who have been taken off texts or have replied STOP, and never between 9 pm and 9 am. Members with the app and notifications on get it as an app notification instead.
              </p>
            )}

            {isEmail && (
              <div className="mt-4">
                <Input label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} placeholder="What the email is about" />
              </div>
            )}
            <div className="mt-4">
              <Textarea ref={bodyRef} label={isEmail ? "Message" : "Text message"} rows={isEmail ? 11 : 5} value={body} onChange={(e) => setBody(e.target.value)} placeholder={isEmail ? "Hi {first_name},\n\n…" : "Hi {first_name}, …"} hint={isEmail ? "Type it as you would any email: blank lines become paragraphs and links become clickable. HTML also works." : undefined} />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-apple-xs text-apple-text-tertiary">Insert:</span>
                  <MergeFieldChips fields={mergeFields.map((k) => ({ key: k }))} targetRef={bodyRef} onInsert={(tok) => setBody((b) => b + tok)} />
                </div>
                {!isEmail && <SegmentCounter text={body} />}
              </div>
            </div>

            <div className="mt-4 rounded-apple border border-apple-border p-3">
              <label className="flex items-center gap-2 text-apple-sm font-medium text-apple-text">
                <input type="checkbox" checked={schedule} onChange={(e) => setSchedule(e.target.checked)} /> <CalendarClock className="h-4 w-4" /> Send later
              </label>
              {schedule && <div className="mt-2 max-w-xs"><Input type="datetime-local" min={minDateTime} value={scheduledFor} onChange={(e) => setScheduledFor(e.target.value)} hint="Your local time" /></div>}
            </div>
          </Card>
        </div>

        {/* ── Summary ── */}
        <div className="space-y-6">
          <Card className="lg:sticky lg:top-4">
            <CardHeader title="3. Check and send" />
            <div className="mt-3">
              <div className="flex items-baseline gap-2">
                <span className="text-apple-3xl font-semibold tabular-nums text-apple-text">{loading && !audience ? "…" : n(willSend)}</span>
                <span className="text-apple-sm text-apple-text-secondary">{willSend === 1 ? "person" : "people"} will get this {noun}</span>
                {loading && audience && <RefreshCw className="h-3.5 w-3.5 animate-spin text-apple-text-tertiary" aria-label="Updating" />}
              </div>
              {loadError && <p className="mt-2 text-apple-xs text-apple-red">The list could not be loaded: {loadError}</p>}
              {counts && (
                <dl className="mt-3 space-y-1 text-apple-xs">
                  {GROUPS.filter((g) => groups.includes(g.key)).map((g) => (
                    <div key={g.key} className="flex justify-between gap-3"><dt className="text-apple-text-secondary">{g.label}</dt><dd className="tabular-nums text-apple-text">{n(counts.byGroup[g.key].willSend)}</dd></div>
                  ))}
                  {locations.length > 1 && locationIds.map((id) => (
                    <div key={id} className="flex justify-between gap-3"><dt className="text-apple-text-tertiary">at {locName(id)}</dt><dd className="tabular-nums text-apple-text-secondary">{n(counts.byLocation[id]?.willSend ?? 0)}</dd></div>
                  ))}
                  {(counts.narrowedOut > 0 || counts.optedOut > 0 || counts.noAddress > 0 || counts.duplicates > 0 || counts.excluded > 0) && <div className="my-2 border-t border-apple-divider" />}
                  {counts.narrowedOut > 0 && <div className="flex justify-between gap-3"><dt className="text-apple-text-secondary">Left out: by narrowing it down</dt><dd className="tabular-nums text-apple-text-secondary">{n(counts.narrowedOut)}</dd></div>}
                  {counts.optedOut > 0 && <div className="flex justify-between gap-3"><dt className="text-apple-text-secondary">Left out: taken off {isEmail ? "email" : "texts"}</dt><dd className="tabular-nums text-apple-orange">{n(counts.optedOut)}</dd></div>}
                  {counts.noAddress > 0 && <div className="flex justify-between gap-3"><dt className="text-apple-text-secondary">Left out: no {isEmail ? "email address" : "mobile number"}</dt><dd className="tabular-nums text-apple-text-secondary">{n(counts.noAddress)}</dd></div>}
                  {counts.duplicates > 0 && <div className="flex justify-between gap-3"><dt className="text-apple-text-secondary">Left out: same {isEmail ? "address" : "number"} as someone else</dt><dd className="tabular-nums text-apple-text-secondary">{n(counts.duplicates)}</dd></div>}
                  {counts.excluded > 0 && <div className="flex justify-between gap-3"><dt className="text-apple-text-secondary">Removed by you</dt><dd className="tabular-nums text-apple-text-secondary">{n(counts.excluded)} <button type="button" className="ml-1 font-medium text-apple-blue hover:underline" onClick={() => setExcludeIds([])}>undo</button></dd></div>}
                  {counts.excluded > 0 && <div className="flex justify-end"><button type="button" disabled={removing} className="font-medium text-apple-red hover:underline disabled:opacity-50" onClick={removeForGood}>Take them off {isEmail ? "email" : "texts"} for good</button></div>}
                </dl>
              )}
              {ruleLines.length > 0 && (
                <ul className="mt-3 space-y-1 rounded-apple-sm bg-apple-fill-secondary p-2 text-[11px] text-apple-text-secondary">
                  {ruleLines.map((line) => <li key={line}>{line}</li>)}
                </ul>
              )}
              {!isEmail && counts && counts.matched > 0 && willSend < counts.matched * 0.2 && (
                <p className="mt-3 rounded-apple-sm bg-apple-orange/10 p-2 text-apple-xs text-apple-text">Only {n(willSend)} of these {n(counts.matched)} people will get a text. The list below shows why each of the others is left out.</p>
              )}
            </div>

            <div className="mt-4 border-t border-apple-divider pt-4">
              <div className="flex items-center justify-between gap-2">
                <div className="text-apple-xs font-medium uppercase tracking-wide text-apple-text-tertiary">Preview</div>
                {receiving.length > 1 && rendered && (
                  <button type="button" className="text-apple-xs font-medium text-apple-blue hover:underline" onClick={() => setSampleIndex((i) => (i + 1) % Math.min(receiving.length, 25))}>Try another person</button>
                )}
              </div>
              {!rendered ? (
                <p className="mt-2 text-apple-xs text-apple-text-tertiary">Write the message to see it with the merge fields filled in.</p>
              ) : (
                <div className="mt-2 overflow-hidden rounded-apple-sm border border-apple-border">
                  <div className="border-b border-apple-divider bg-apple-fill-secondary px-3 py-1.5 text-[11px] text-apple-text-secondary">As {rendered.name} would see it</div>
                  {isEmail ? (
                    <>
                      <div className="border-b border-apple-divider px-3 py-2 text-apple-sm font-semibold text-apple-text">{rendered.subject || <span className="font-normal text-apple-text-tertiary">No subject yet</span>}</div>
                      <iframe title="Email preview" sandbox="" className="h-64 w-full bg-white" srcDoc={`<!doctype html><html><body style="margin:12px;font:14px/1.5 -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;color:#1c1c1e">${rendered.body}</body></html>`} />
                    </>
                  ) : (
                    <div className="bg-white p-3"><div className="inline-block max-w-full whitespace-pre-wrap break-words rounded-2xl bg-apple-fill-secondary px-3 py-2 text-apple-sm text-apple-text">{rendered.body}</div></div>
                  )}
                </div>
              )}
              {isEmail && <p className="mt-2 text-[11px] text-apple-text-tertiary">Every email also carries the Tee24 header and an unsubscribe link that works without signing in{comms.bccEmail ? `. A copy of each one goes to ${comms.bccEmail}` : ""}. Anyone who unsubscribes is taken off email automatically.</p>}
            </div>

            <div className="mt-4 space-y-2">
              <Button variant="secondary" className="w-full" iconLeft={<FlaskConical className="h-4 w-4" />} onClick={sendTest} loading={busy === "test"} disabled={!body.trim() || !myAddress || (isEmail && !subject.trim())}>
                Send a preview to me
              </Button>
              <p className="text-center text-[11px] text-apple-text-tertiary">
                {myAddress ? `Goes only to ${myAddress}, marked [TEST].` : `Your admin profile has no ${isEmail ? "email address" : "phone number"}, so a preview cannot be sent to you.`}
              </p>
              <Button className="w-full" iconLeft={<Send className="h-4 w-4" />} onClick={() => setConfirming(true)} disabled={!ready}>
                {schedule ? "Schedule" : "Send"} to {people(willSend)}
              </Button>
              {!schedule && willSend > 0 && <p className="text-center text-[11px] text-apple-text-tertiary">Starts straight away and goes out about {n(pace.size)} every {pace.minutes} minutes: roughly {minutes} minutes in all.</p>}
            </div>
          </Card>
        </div>
      </div>

      {/* ── The list ── */}
      <Card padded={false}>
        <div className="flex flex-wrap items-end justify-between gap-3 p-5 pb-3">
          <div>
            <h2 className="text-apple-base font-semibold text-apple-text">The list</h2>
            <p className="text-apple-sm text-apple-text-secondary">{counts ? `${n(counts.matched)} matched · ${n(willSend)} will receive it` : "Loading…"}. Untick anyone you want to leave out of this message.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56"><Input placeholder="Search name, email or phone" value={search} onChange={(e) => { setSearch(e.target.value); setShown(PAGE); }} prefix={<Search className="h-4 w-4" />} /></div>
            <select aria-label="Show" value={reachFilter} onChange={(e) => { setReachFilter(e.target.value as Reach | "ALL"); setShown(PAGE); }} className="rounded-apple-sm border border-apple-border bg-white px-3 py-2.5 text-apple-sm text-apple-text">
              <option value="ALL">Everyone matched</option>
              {(Object.keys(REACH_LABEL) as Reach[]).map((r) => <option key={r} value={r}>{REACH_LABEL[r]}</option>)}
            </select>
            {canExport && <Button variant="secondary" size="sm" iconLeft={<Download className="h-4 w-4" />} onClick={downloadCsv} disabled={recipients.length === 0}>Download</Button>}
          </div>
        </div>
        <div className="max-h-[520px] overflow-auto">
          <table className="w-full text-apple-sm">
            <thead className="sticky top-0 z-10 border-y border-apple-divider bg-apple-fill-secondary text-apple-xs uppercase text-apple-text-tertiary">
              <tr>
                <th className="w-10 px-5 py-2" />
                <th className="px-3 py-2 text-left">Name</th>
                <th className="px-3 py-2 text-left">{isEmail ? "Email" : "Mobile"}</th>
                {locations.length > 1 && <th className="px-3 py-2 text-left">Location</th>}
                <th className="px-3 py-2 text-left">Group</th>
                {rules.state && <th className="px-3 py-2 text-left">State</th>}
                {rules.age && <th className="px-3 py-2 text-right">Age</th>}
                {rules.league && <th className="px-3 py-2 text-left">League</th>}
                <th className="px-3 py-2 text-right">Visits, {windowDays} days</th>
                <th className="px-3 py-2 text-left">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-apple-divider">
              {visible.slice(0, shown).map((r: OrgRecipient) => {
                const removable = r.reach === "OK" || r.reach === "EXCLUDED";
                return (
                  <tr key={r.id} className={r.reach === "OK" ? "" : "text-apple-text-tertiary"}>
                    <td className="px-5 py-2">
                      <input type="checkbox" aria-label={`Send to ${r.name}`} checked={r.reach === "OK"} disabled={!removable} onChange={() => setExcludeIds((v) => toggle(v, r.id))} />
                    </td>
                    <td className="px-3 py-2 font-medium text-apple-text">{r.name}</td>
                    <td className="px-3 py-2">{(isEmail ? r.email : r.phone) || "—"}</td>
                    {locations.length > 1 && <td className="px-3 py-2">{locName(r.locationId)}</td>}
                    <td className="px-3 py-2">{GROUP_LABEL[r.group]}{r.tier ? ` · ${tiers.find((t) => t.key === r.tier)?.label.toLowerCase()}` : ""}{r.status === "FROZEN" ? " · frozen" : ""}{r.cancelledAt ? ` · ${monthYear(r.cancelledAt)}` : ""}</td>
                    {rules.state && <td className="px-3 py-2">{r.state ?? "—"}</td>}
                    {rules.age && <td className="px-3 py-2 text-right tabular-nums">{r.age ?? "—"}</td>}
                    {rules.league && <td className="px-3 py-2">{r.leagues.map(leagueName).join(", ") || "—"}</td>}
                    <td className="px-3 py-2 text-right tabular-nums">{r.visits ?? "—"}</td>
                    <td className="px-3 py-2"><Badge tone={REACH_TONE[r.reach]} size="sm">{REACH_LABEL[r.reach]}</Badge></td>
                  </tr>
                );
              })}
              {visible.length === 0 && (
                <tr><td colSpan={10} className="px-5 py-10 text-center text-apple-text-secondary">{loading ? "Loading the list…" : groups.length === 0 ? "Pick a group above to build the list." : ruleLines.length > 0 ? "Nobody matches. Try loosening what you narrowed it down by." : "Nobody matches."}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {visible.length > shown && (
          <div className="border-t border-apple-divider p-3 text-center">
            <button type="button" className="text-apple-sm font-medium text-apple-blue hover:underline" onClick={() => setShown((s) => s + 500)}>Showing {n(shown)} of {n(visible.length)}. Show more</button>
          </div>
        )}
      </Card>

      <RemovePeople locations={locations} version={listVersion} onChanged={() => setListVersion((v) => v + 1)} />

      {/* ── Recent ── */}
      <Card>
        <CardHeader title="Recent broadcasts" subtitle="Sent from this page" action={<Button variant="ghost" size="sm" iconLeft={<RefreshCw className="h-4 w-4" />} onClick={refreshBroadcasts}>Refresh</Button>} />
        {broadcasts.length === 0 ? (
          <p className="mt-3 text-apple-sm text-apple-text-secondary">Nothing has been sent from here yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-apple-divider">
            {broadcasts.map((b) => {
              const total = b.progress.sent + b.progress.waiting + b.progress.failed + b.progress.unsubscribed;
              const done = total > 0 ? Math.round(((total - b.progress.waiting) / total) * 100) : 100;
              return (
                <li key={b.id} className="py-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="info" size="sm">{b.channel === "EMAIL" ? "Email" : "Text"}</Badge>
                        <span className="truncate text-apple-sm font-medium text-apple-text">{b.subject || b.snippet || "(no text)"}</span>
                      </div>
                      <div className="mt-0.5 text-apple-xs text-apple-text-secondary">
                        {when(b.batchAt)}{b.sentBy ? ` · ${b.sentBy}` : ""} · {b.groups.map((g) => GROUP_LABEL[g].toLowerCase()).join(", ") || "list"}{b.tiers.length && b.tiers.length < tiers.length ? ` (${b.tiers.map((k) => tiers.find((t) => t.key === k)?.label.toLowerCase()).join(", ")})` : ""} · {b.locationIds.map(locName).filter(Boolean).join(", ")}
                      </div>
                      {b.rulesSummary.length > 0 && <div className="mt-0.5 text-apple-xs text-apple-text-tertiary">{b.rulesSummary.join(" · ")}</div>}
                    </div>
                    <div className="flex shrink-0 items-center gap-3 text-apple-xs tabular-nums">
                      <span className="text-apple-green">{n(b.progress.sent)} sent</span>
                      {b.progress.waiting > 0 && <span className="text-apple-blue">{n(b.progress.waiting)} waiting</span>}
                      {b.progress.failed > 0 && <span className="text-apple-red">{n(b.progress.failed)} not sent</span>}
                      {b.progress.unsubscribed > 0 && <span className="text-apple-text-secondary">{n(b.progress.unsubscribed)} opted out first</span>}
                      {b.progress.waiting > 0 && <Button variant="secondary" size="sm" iconLeft={<Square className="h-3.5 w-3.5" />} onClick={() => stop(b)}>Stop</Button>}
                    </div>
                  </div>
                  {b.progress.waiting > 0 && (
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-apple-fill-secondary"><div className="h-full rounded-full bg-apple-blue" style={{ width: `${done}%` }} /></div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Modal
        open={confirming}
        onClose={() => (busy === "send" ? undefined : setConfirming(false))}
        title={`${schedule ? "Schedule" : "Send"} this ${noun} to ${people(willSend)}?`}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={busy === "send"}>Go back</Button>
            <Button iconLeft={<Send className="h-4 w-4" />} onClick={send} loading={busy === "send"}>{schedule ? "Schedule it" : `Send to ${people(willSend)}`}</Button>
          </div>
        }
      >
        <dl className="space-y-2 text-apple-sm">
          <div className="flex justify-between gap-4"><dt className="text-apple-text-secondary">To</dt><dd className="text-right text-apple-text">{groupSummary || "nobody"} at {locationIds.map(locName).join(" and ")}</dd></div>
          {ruleLines.length > 0 && <div className="flex justify-between gap-4"><dt className="shrink-0 text-apple-text-secondary">Narrowed to</dt><dd className="space-y-0.5 text-right text-apple-text">{ruleLines.map((line) => <div key={line}>{line}</div>)}</dd></div>}
          {isEmail && <div className="flex justify-between gap-4"><dt className="text-apple-text-secondary">Subject</dt><dd className="text-right text-apple-text">{subject}</dd></div>}
          <div className="flex justify-between gap-4"><dt className="text-apple-text-secondary">When</dt><dd className="text-right text-apple-text">{schedule && scheduledFor ? when(new Date(scheduledFor).toISOString()) : `Starting straight away, about ${minutes} minutes to finish`}</dd></div>
        </dl>
        <p className="mt-4 text-apple-xs text-apple-text-secondary">A message that has gone out cannot be taken back. You can stop the ones still waiting from Recent broadcasts below.</p>
      </Modal>
    </div>
  );
}
