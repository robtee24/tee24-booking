"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Search, UserMinus, UserPlus } from "lucide-react";
import { Badge, Button, Card, Input, useToast } from "@/components/ui";
import type { MessageListPerson, MessageListResult } from "@/services/message-list.service";

type Loc = { id: string; shortName: string };
type Channel = "SMS" | "EMAIL";
type View = "search" | "removed";

const GROUP_LABEL: Record<MessageListPerson["group"], string> = { MEMBERS: "Member", CANCELLED: "Cancelled", GUESTS: "Guest" };
const n = (v: number) => v.toLocaleString("en-US");
const people = (v: number) => `${n(v)} ${v === 1 ? "person" : "people"}`;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const channelWords = (channels: Channel[]) => (channels.length === 2 ? "texts and email" : channels[0] === "SMS" ? "texts" : "email");

async function call<T>(path: string, json?: unknown): Promise<T> {
  const res = await fetch(path, json === undefined ? { cache: "no-store" } : { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) });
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

function OnOff({ on, off }: { on: boolean; off: { reason: string; at: string } | null }) {
  if (on) return <Badge tone="success" size="sm">On the list</Badge>;
  return (
    <div>
      <Badge tone="warn" size="sm">Taken off</Badge>
      <div className="mt-0.5 text-[11px] text-apple-text-tertiary">{off ? `${off.reason} · ${day(off.at)}` : "Opted out"}</div>
    </div>
  );
}

/**
 * Take people off texts, email or both for every future send, and add them back.
 * Find them by searching, tick them, and choose what to take them off.
 */
export function RemovePeople({ locations, version, onChanged }: { locations: Loc[]; /** Bumped when the list changed somewhere else on the page. */ version: number; onChanged: () => void }) {
  const { toast } = useToast();
  const [view, setView] = useState<View>("search");
  const [q, setQ] = useState("");
  const [result, setResult] = useState<MessageListResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  const query = q.trim();
  useEffect(() => {
    let stale = false;
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await call<MessageListResult>(`/api/admin/org-messaging/list?q=${encodeURIComponent(query)}${view === "removed" ? "&removed=1" : ""}`);
        if (stale) return;
        setResult(res);
        setError(null);
        // Keep only the ticks that are still on screen.
        setSelected((s) => s.filter((id) => res.people.some((p) => p.id === id)));
      } catch (e) {
        if (!stale) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!stale) setLoading(false);
      }
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [query, view, reload, version]);

  const rows = useMemo(() => result?.people ?? [], [result]);
  const picked = useMemo(() => rows.filter((p) => selected.includes(p.id)), [rows, selected]);
  const locName = (id: string) => locations.find((l) => l.id === id)?.shortName ?? "";
  const allTicked = rows.length > 0 && rows.every((p) => selected.includes(p.id));
  const canRemove = { SMS: picked.some((p) => p.texts), EMAIL: picked.some((p) => p.emails) };
  const canRestore = { SMS: picked.some((p) => !p.texts), EMAIL: picked.some((p) => !p.emails) };

  async function change(action: "remove" | "restore", channels: Channel[]) {
    const who = picked.length === 1 ? picked[0].name : people(picked.length);
    const words = channelWords(channels);
    const ask =
      action === "remove"
        ? `Take ${who} off ${words}?\n\nThey will be left out of every message you send from here until you add them back. Messages about their own account, such as receipts and reservation reminders, still reach them.`
        : `Add ${who} back to ${words}?\n\nOnly do this if they have asked to hear from you again.`;
    if (!window.confirm(ask)) return;
    setBusy(true);
    try {
      const res = await call<{ people: number; changed: Record<Channel, number> }>("/api/admin/org-messaging/list", { action, channels, memberIds: picked.map((p) => p.id) });
      const records = Math.max(res.changed.SMS, res.changed.EMAIL);
      toast({
        tone: "success",
        title: records === 0 ? "Nothing needed changing" : action === "remove" ? `${who} taken off ${words}` : `${who} added back to ${words}`,
        description: records > picked.length ? "Other records with the same number or address were changed too." : undefined,
      });
      setSelected([]);
      setReload((v) => v + 1);
      onChanged();
    } catch (e) {
      toast({ tone: "error", title: "Nothing was changed", description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const empty = error
    ? `The list could not be loaded: ${error}`
    : loading && !result
      ? "Loading…"
      : view === "removed"
        ? query.length >= 2 ? "Nobody who has been taken off matches." : "Nobody has been taken off."
        : query.length < 2 ? "Type a name, email address or phone number to find someone." : "Nobody matches.";

  return (
    <Card padded={false}>
      <div className="flex flex-wrap items-end justify-between gap-3 p-5 pb-3">
        <div>
          <h2 className="text-apple-base font-semibold text-apple-text">Remove people from messages</h2>
          <p className="max-w-2xl text-apple-sm text-apple-text-secondary">Find someone, tick them, and take them off texts, email or both. They are left out of every later send until you add them back.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-apple-pill bg-apple-fill-secondary p-0.5" role="group" aria-label="Show">
            {([["search", "Search everyone"], ["removed", `Taken off${result ? ` · ${n(result.removedCount)}` : ""}`]] as const).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={view === key} onClick={() => { setView(key); setSelected([]); }} className={`rounded-apple-pill px-3 py-1.5 text-apple-xs font-medium transition-colors ${view === key ? "bg-white text-apple-text shadow-sm" : "text-apple-text-secondary hover:text-apple-text"}`}>
                {label}
              </button>
            ))}
          </div>
          <div className="w-64"><Input placeholder="Search name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} prefix={<Search className="h-4 w-4" />} /></div>
        </div>
      </div>

      {picked.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-y border-apple-divider bg-apple-blue/5 px-5 py-2.5 text-apple-sm">
          <span className="font-medium text-apple-text">{people(picked.length)} ticked</span>
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-apple-xs text-apple-text-secondary">Take off</span>
            <Button variant="secondary" size="sm" iconLeft={<UserMinus className="h-3.5 w-3.5" />} disabled={busy || !canRemove.SMS} onClick={() => change("remove", ["SMS"])}>Texts</Button>
            <Button variant="secondary" size="sm" iconLeft={<UserMinus className="h-3.5 w-3.5" />} disabled={busy || !canRemove.EMAIL} onClick={() => change("remove", ["EMAIL"])}>Email</Button>
            <Button variant="secondary" size="sm" iconLeft={<UserMinus className="h-3.5 w-3.5" />} disabled={busy || (!canRemove.SMS && !canRemove.EMAIL)} onClick={() => change("remove", ["SMS", "EMAIL"])}>Both</Button>
          </span>
          {(canRestore.SMS || canRestore.EMAIL) && (
            <span className="flex flex-wrap items-center gap-1.5">
              <span className="text-apple-xs text-apple-text-secondary">Add back to</span>
              <Button variant="ghost" size="sm" iconLeft={<UserPlus className="h-3.5 w-3.5" />} disabled={busy || !canRestore.SMS} onClick={() => change("restore", ["SMS"])}>Texts</Button>
              <Button variant="ghost" size="sm" iconLeft={<UserPlus className="h-3.5 w-3.5" />} disabled={busy || !canRestore.EMAIL} onClick={() => change("restore", ["EMAIL"])}>Email</Button>
            </span>
          )}
          <button type="button" className="ml-auto text-apple-xs font-medium text-apple-blue hover:underline" onClick={() => setSelected([])}>Clear</button>
        </div>
      )}

      <div className="max-h-[440px] overflow-auto">
        <table className="w-full text-apple-sm">
          <thead className="sticky top-0 z-10 border-y border-apple-divider bg-apple-fill-secondary text-apple-xs uppercase text-apple-text-tertiary">
            <tr>
              <th className="w-10 px-5 py-2">
                <input type="checkbox" aria-label="Tick everyone shown" checked={allTicked} disabled={rows.length === 0} onChange={() => setSelected(allTicked ? [] : rows.map((p) => p.id))} />
              </th>
              <th className="px-3 py-2 text-left">Name</th>
              <th className="px-3 py-2 text-left">Email</th>
              <th className="px-3 py-2 text-left">Mobile</th>
              {locations.length > 1 && <th className="px-3 py-2 text-left">Location</th>}
              <th className="px-3 py-2 text-left">Group</th>
              <th className="px-3 py-2 text-left">Texts</th>
              <th className="px-3 py-2 text-left">Email</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-apple-divider">
            {rows.map((p) => (
              <tr key={p.id} className={selected.includes(p.id) ? "bg-apple-blue/5" : ""}>
                <td className="px-5 py-2 align-top">
                  <input type="checkbox" aria-label={`Tick ${p.name}`} checked={selected.includes(p.id)} onChange={() => setSelected((s) => (s.includes(p.id) ? s.filter((id) => id !== p.id) : [...s, p.id]))} />
                </td>
                <td className="whitespace-nowrap px-3 py-2 align-top font-medium text-apple-text">{p.name}</td>
                <td className="px-3 py-2 align-top">{p.email || "—"}</td>
                <td className="whitespace-nowrap px-3 py-2 align-top">{p.phone || "—"}</td>
                {locations.length > 1 && <td className="px-3 py-2 align-top">{locName(p.locationId)}</td>}
                <td className="px-3 py-2 align-top">{GROUP_LABEL[p.group]}</td>
                <td className="min-w-[9.5rem] px-3 py-2 align-top"><OnOff on={p.texts} off={p.textsOff} /></td>
                <td className="min-w-[9.5rem] px-3 py-2 pr-5 align-top"><OnOff on={p.emails} off={p.emailsOff} /></td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={8} className={`px-5 py-10 text-center ${error ? "text-apple-red" : "text-apple-text-secondary"}`}>{empty}</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {result && result.total > rows.length && (
        <div className="border-t border-apple-divider p-3 text-center text-apple-sm text-apple-text-secondary">Showing the first {n(rows.length)} of {n(result.total)}. Search to narrow it down.</div>
      )}
    </Card>
  );
}
