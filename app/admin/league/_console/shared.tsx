"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatMoney, useToast } from "@/components/ui";
import type { adminLeagueDetail } from "@/services/league.service";

export type Detail = Awaited<ReturnType<typeof adminLeagueDetail>>;
export type AdminWeek = Detail["adminWeeks"][number];
export type AdminScore = AdminWeek["scores"][number];
export type AdminEntry = AdminWeek["entries"][number];
export type AdminPlayer = Detail["players"][number];
export type WeekView = Detail["weeks"][number];

export async function post(body: Record<string, unknown>) {
  const res = await fetch("/api/admin/league", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.ok === false) throw new Error(j.error || "Request failed");
  return j;
}

/** Entry badge: PAID / WAIVED are in the money, FREE chose to play for free. */
/** In that week's money: bought in, or had the buy-in waived by staff. Under-18 players never are. */
export const inTheMoney = (status: string | null, isMinor = false) => !isMinor && (status === "PAID" || status === "WAIVED");
/** Played the week without being in the money: chose free, or is under 18. */
export const playedFree = (status: string | null, isMinor = false) => status === "FREE" || (isMinor && status === "WAIVED");

/** An under-18 player's entry is stored as WAIVED, but they play free and can't win money. */
export const entryTone = (status: string, isMinor = false) => (isMinor && status === "WAIVED" ? "info" : status === "PAID" || status === "WAIVED" ? "success" : status === "FREE" ? "info" : status === "FAILED" ? "danger" : "warn");
export const entryLabel = (status: string, isMinor = false) => (isMinor && status === "WAIVED" ? "UNDER 18 · FREE" : status === "PAID" ? "MONEY · PAID" : status === "WAIVED" ? "MONEY · BUY-IN WAIVED" : status === "FREE" ? "FREE · NO WINNINGS" : status === "FAILED" ? "BUY-IN FAILED" : status);
export const entryShort = (status: string | null, isMinor = false) => (isMinor && status === "WAIVED" ? "Under 18" : status === "PAID" ? "Money" : status === "WAIVED" ? "Waived" : status === "FREE" ? "Free" : status === "FAILED" ? "Failed" : status === "PENDING" ? "Pending" : "—");

/**
 * Dates are shown in the league's own time zone (the one its Sunday deadline
 * is in), not the browser's, so staff anywhere see the same times and the
 * page renders the same on the server and in the browser.
 */
export function fmt(iso: string, timeZone: string) {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone });
}
export function fmtDay(iso: string, timeZone: string, withYear = false) {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(withYear ? { year: "numeric" as const } : {}), timeZone });
}

export const ordinal = (n: number | null | undefined) => {
  if (n == null) return "—";
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
};

export const payoutKindLabel = (kind: string) =>
  (({ GROSS_1: "1st straight", GROSS_2: "2nd straight", NET_1: "1st handicapped", NET_2: "2nd handicapped", TEAM_1: "Team of the week", TEAM_2: "2nd team", CHAMPIONSHIP: "Championship", ADJUSTMENT: "Adjustment" }) as Record<string, string>)[kind] ?? kind;

type PaidChange = { name: string; kind: string; weekNumber?: number; wasCents: number; nowCents: number };

/** A recompute changed winnings that were already ticked "paid out": staff must settle the difference by hand. */
export function paidChangeText(changes: PaidChange[] | undefined | null): string | null {
  if (!changes?.length) return null;
  return `Winnings already paid out have changed: ${changes.map((c) => `${c.name} was paid ${formatMoney(c.wasCents)} (${c.weekNumber ? `week ${c.weekNumber}, ` : ""}${payoutKindLabel(c.kind)}), now due ${formatMoney(c.nowCents)}`).join("; ")}. Settle the difference with the player.`;
}

export type Run = (label: string, body: Record<string, unknown>, okMsg?: string | ((j: Record<string, unknown>) => string)) => Promise<Record<string, unknown> | null>;

/** One place for "post an admin action, toast the result, reload the data". */
export function useLeagueActions(): { busy: string | null; run: Run } {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const run: Run = async (label, body, okMsg) => {
    setBusy(label);
    try {
      const j = await post(body);
      toast({ tone: "success", title: typeof okMsg === "function" ? okMsg(j) : okMsg ?? "Saved" });
      const warn = paidChangeText(j.paidOutChanged as PaidChange[] | undefined);
      if (warn) toast({ tone: "error", title: warn, durationMs: 30000 });
      router.refresh();
      return j;
    } catch (e) {
      // Long enough to read: these are usually about a card or a refund.
      toast({ tone: "error", title: e instanceof Error ? e.message : "Failed", durationMs: 12000 });
      return null;
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

export function Kpi({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: "green" | "red" | "orange" }) {
  const color = tone === "green" ? "text-apple-green" : tone === "red" ? "text-apple-red" : tone === "orange" ? "text-apple-orange" : "text-apple-text";
  return (
    <div className="rounded-apple-sm bg-apple-fill-secondary p-2.5">
      <div className="text-[10px] uppercase tracking-wide text-apple-text-tertiary">{label}</div>
      <div className={`font-semibold tabular-nums ${color}`}>{value}</div>
      {sub ? <div className="text-apple-xs text-apple-text-tertiary">{sub}</div> : null}
    </div>
  );
}

/** The 18 holes with out / in / total. With a par row, each hole is tinted against par. */
export function HoleGrid({ holes, par }: { holes: number[]; par?: number[] | null }) {
  const out = holes.slice(0, 9).reduce((a, b) => a + b, 0);
  const inn = holes.slice(9).reduce((a, b) => a + b, 0);
  const tint = (i: number) => {
    if (!par) return "bg-apple-fill-secondary text-apple-text-secondary";
    const d = holes[i]! - par[i]!;
    return d < 0 ? "bg-apple-green/15 text-apple-green" : d === 0 ? "bg-apple-fill-secondary text-apple-text" : d === 1 ? "bg-apple-orange/10 text-apple-orange" : "bg-apple-red/10 text-apple-red";
  };
  const cell = (i: number) => (
    <div key={i} className={`rounded py-0.5 ${tint(i)}`}>
      <span className="block text-[9px] text-apple-text-tertiary">{i + 1}</span>
      {holes[i]}
    </div>
  );
  const sumCell = (label: string, v: number) => (
    <div className="rounded bg-slate-200 py-0.5 font-semibold text-apple-text">
      <span className="block text-[9px] font-normal text-apple-text-tertiary">{label}</span>
      {v}
    </div>
  );
  return (
    <div className="grid gap-1 text-center text-[11px] tabular-nums sm:grid-cols-2">
      <div className="grid grid-cols-10 gap-0.5">{Array.from({ length: 9 }, (_, i) => cell(i))}{sumCell("OUT", out)}</div>
      <div className="grid grid-cols-10 gap-0.5">{Array.from({ length: 9 }, (_, i) => cell(i + 9))}{sumCell("IN", inn)}</div>
    </div>
  );
}

export function toLocalInput(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A table header cell that sorts when clicked. */
export function SortTh<K extends string>({ k, sort, setSort, children, right }: { k: K; sort: { key: K; dir: 1 | -1 }; setSort: (s: { key: K; dir: 1 | -1 }) => void; children: React.ReactNode; right?: boolean }) {
  const on = sort.key === k;
  return (
    <th className={`px-3 py-2 ${right ? "text-right" : ""}`}>
      <button type="button" className={`inline-flex items-center gap-0.5 uppercase tracking-wide hover:text-apple-text ${on ? "text-apple-text" : ""}`} onClick={() => setSort({ key: k, dir: on ? (sort.dir === 1 ? -1 : 1) : 1 })}>
        {children}
        <span className="text-[9px]">{on ? (sort.dir === 1 ? "▲" : "▼") : ""}</span>
      </button>
    </th>
  );
}

export function csvHref(rows: (string | number | null | undefined)[][]) {
  return `data:text/csv;charset=utf-8,${encodeURIComponent(rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n"))}`;
}

/**
 * League rule: a mulligan on a shot that was not a misread forfeits all winnings.
 * Confirms in words, posts, and returns the message to show (and whether it is an error).
 */
export async function forfeitWinnings(w: { playerId: string; name: string; liveCents: number; paidCents: number }): Promise<{ tone: "success" | "error"; title: string } | null> {
  const unpaid = w.liveCents - w.paidCents;
  const lines = [
    `Forfeit all of ${w.name}'s winnings (${formatMoney(w.liveCents)})?`,
    "",
    unpaid > 0 ? `• ${formatMoney(unpaid)} not paid out yet will be cancelled.` : null,
    w.paidCents > 0 ? `• ${formatMoney(w.paidCents)} already marked paid will be CHARGED to their card on file now.` : null,
    `• ${formatMoney(w.liveCents)} goes to the championship pot.`,
    "",
    "Use this when a player took a mulligan on a shot that was not a misread.",
  ].filter((x) => x !== null);
  if (!confirm(lines.join("\n"))) return null;
  try {
    const r = await post({ action: "forfeit-winnings", playerId: w.playerId });
    const parts = [
      r.cancelledCents > 0 ? `${formatMoney(r.cancelledCents)} unpaid winnings cancelled` : null,
      r.chargedCents > 0 ? `${formatMoney(r.chargedCents)} charged to the card ending ${r.charge?.last4 ?? "····"}` : null,
      r.toChampionshipCents > 0 ? `${formatMoney(r.toChampionshipCents)} added to the championship pot` : null,
    ].filter(Boolean);
    if (r.charge?.status === "FAILED") {
      return { tone: "error", title: `${formatMoney(r.notChargedCents)} already paid out could not be charged back: ${r.charge.reason}. Those winnings were left as they were. Fix the card and press Forfeit again.${parts.length ? ` Done so far: ${parts.join("; ")}.` : ""}` };
    }
    return { tone: "success", title: `${w.name}: ${parts.join("; ")}.` };
  } catch (e) {
    return { tone: "error", title: e instanceof Error ? e.message : "Failed" };
  }
}
