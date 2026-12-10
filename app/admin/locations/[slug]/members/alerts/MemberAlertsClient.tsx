"use client";

import React from "react";
import Link from "next/link";
import { AlertTriangle, CreditCard, DoorClosed, Mail, Trophy, UserMinus } from "lucide-react";
import { adminRoutes } from "@/lib/admin/routes";
import { Badge, Button, Card, CardHeader, DataTable, PageHeader, StatusBadge, formatMoney, type Column } from "@/components/ui";
import { BarChart, DonutChart } from "@/components/ui/charts";
import { CHART_COLORS } from "@/components/ui/charts/theme";
import { RISK_LABEL, type RiskLevel } from "@/lib/member-alerts";
import type { AtRiskRow, CardAlertRow, ExpiringCardRow, FailedOpenRow, FailedPaymentRow, MemberAlerts, TopRow } from "@/services/member-alerts.service";

const DAY_MS = 86_400_000;
const PREVIEW_ROWS = 8;

/* ── Small pieces ─────────────────────────────────────────────────────────── */

function Tile({ href, icon, label, value, hint, tone }: { href: string; icon: React.ReactNode; label: string; value: string; hint: string; tone: "red" | "orange" | "blue" | "green" }) {
  const color = { red: "text-apple-red bg-apple-red/10", orange: "text-apple-orange bg-apple-orange/10", blue: "text-apple-blue bg-apple-blue/10", green: "text-apple-green bg-apple-green/10" }[tone];
  return (
    <a href={href} className="block min-w-0 rounded-apple bg-white p-3 shadow-apple sm:p-4 transition-shadow hover:shadow-apple-md focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30">
      <div className="flex items-center gap-2">
        <span className={`flex h-7 w-7 items-center justify-center rounded-full ${color}`}>{icon}</span>
        <span className="text-apple-xs font-medium uppercase tracking-wide text-apple-text-tertiary">{label}</span>
      </div>
      <div className="mt-2 text-apple-2xl font-semibold tabular-nums text-apple-text">{value}</div>
      <div className="mt-0.5 text-apple-xs text-apple-text-secondary">{hint}</div>
    </a>
  );
}

/** Horizontal bars with the number at the end: reads better than a chart for a handful of categories. */
function BarList({ rows, format = (n) => n.toLocaleString() }: { rows: Array<{ label: string; value: number; color: string; note?: string }>; format?: (n: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="flex items-baseline justify-between gap-3 text-apple-sm">
            <span className="min-w-0 truncate text-apple-text">{r.label}{r.note && <span className="ml-1.5 text-apple-xs text-apple-text-tertiary">{r.note}</span>}</span>
            <span className="shrink-0 font-medium tabular-nums text-apple-text">{format(r.value)}</span>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-apple-fill-secondary">
            <div className="h-full rounded-full" style={{ width: `${r.value > 0 ? Math.max(2, (r.value / max) * 100) : 0}%`, backgroundColor: r.color }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "red" | "orange" | "green" }) {
  const color = tone === "red" ? "text-apple-red" : tone === "orange" ? "text-apple-orange" : tone === "green" ? "text-apple-green" : "text-apple-text";
  return (
    <div className="rounded-apple-sm bg-apple-fill-secondary/60 px-3 py-2.5">
      <dd className={`text-apple-xl font-semibold tabular-nums ${color}`}>{value}</dd>
      <dt className="mt-0.5 text-apple-xs text-apple-text-secondary">{label}</dt>
    </div>
  );
}

function Person({ row, slugFallback }: { row: { id: string; name: string; status: string; locationSlug: string; email?: string; phone?: string }; slugFallback: string }) {
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-1.5">
        <Link href={adminRoutes.loc.members.detail(row.locationSlug || slugFallback, row.id)} className="font-medium text-apple-text hover:underline">{row.name}</Link>
        {row.status !== "ACTIVE" && <StatusBadge status={row.status} size="sm" />}
      </div>
      {(row.email || row.phone) && <div className="truncate text-apple-xs text-apple-text-tertiary">{[row.email, row.phone].filter(Boolean).join(" · ")}</div>}
    </div>
  );
}

/** A table that shows the first few rows and opens up on request, with a name filter once it is long. */
function AlertTable<T extends { id: string; name: string }>({ rows, columns, empty, noun }: { rows: T[]; columns: Column<T>[]; empty: string; noun: string }) {
  const [open, setOpen] = React.useState(false);
  const [find, setFind] = React.useState("");
  const needle = find.trim().toLowerCase();
  const filtered = needle ? rows.filter((r) => r.name.toLowerCase().includes(needle)) : rows;
  const shown = open || needle ? filtered : filtered.slice(0, PREVIEW_ROWS);
  if (rows.length === 0) return <p className="rounded-apple-sm bg-apple-fill-secondary/60 px-4 py-6 text-center text-apple-sm text-apple-text-secondary">{empty}</p>;
  return (
    <div>
      {rows.length > PREVIEW_ROWS && (
        <div className="mb-2 flex items-center justify-between gap-3">
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Find a ${noun}…`} aria-label={`Find a ${noun}`} className="h-8 w-full max-w-[220px] rounded-apple-sm border border-apple-border bg-white px-2.5 text-apple-sm text-apple-text placeholder:text-apple-text-tertiary focus:border-apple-blue focus:outline-none" />
          <span className="shrink-0 text-apple-xs text-apple-text-tertiary">{needle ? `${filtered.length} of ${rows.length}` : `${rows.length} ${noun}s`}</span>
        </div>
      )}
      <div className="overflow-x-auto">
        <DataTable columns={columns} rows={shown} rowKey={(r) => r.id} density="compact" empty={<span className="text-apple-sm text-apple-text-secondary">No one matches “{find}”.</span>} />
      </div>
      {!needle && rows.length > PREVIEW_ROWS && (
        <button type="button" onClick={() => setOpen((v) => !v)} className="mt-2 text-apple-sm font-medium text-apple-blue hover:underline">
          {open ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </div>
  );
}

function Segmented<K extends string>({ value, onChange, options, label }: { value: K; onChange: (k: K) => void; options: Array<{ key: K; label: string }>; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-full bg-apple-fill-secondary p-0.5">
      {options.map((o) => (
        <button key={o.key} type="button" aria-pressed={o.key === value} onClick={() => onChange(o.key)} className={`rounded-full px-3 py-1 text-apple-xs font-medium transition-colors ${o.key === value ? "bg-white text-apple-text shadow-sm" : "text-apple-text-secondary hover:text-apple-text"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Ranked({ rows, format, color, slug, empty }: { rows: TopRow[]; format: (n: number) => string; color: string; slug: string; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (rows.length === 0) return <p className="py-6 text-center text-apple-sm text-apple-text-secondary">{empty}</p>;
  return (
    <ol className="space-y-2.5">
      {rows.map((r, i) => (
        <li key={r.id} className="flex items-center gap-3">
          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums ${i < 3 ? "bg-apple-text text-white" : "bg-apple-fill-secondary text-apple-text-secondary"}`}>{i + 1}</span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-3">
              <Link href={adminRoutes.loc.members.detail(r.locationSlug || slug, r.id)} className="min-w-0 truncate text-apple-sm font-medium text-apple-text hover:underline">{r.name}</Link>
              <span className="shrink-0 text-apple-sm font-semibold tabular-nums text-apple-text">{format(r.value)}</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-apple-fill-secondary">
              <div className="h-full rounded-full" style={{ width: `${Math.max(2, (r.value / max) * 100)}%`, backgroundColor: color }} />
            </div>
            {r.detail && <div className="mt-0.5 truncate text-apple-xs text-apple-text-tertiary">{r.detail}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/* ── Page ─────────────────────────────────────────────────────────────────── */

const RISK_TONE: Record<RiskLevel, "danger" | "warn" | "muted"> = { HIGH: "danger", MEDIUM: "warn", WATCH: "muted" };
const GAP_COLORS = [CHART_COLORS.green, CHART_COLORS.green, CHART_COLORS.yellow, CHART_COLORS.orange, CHART_COLORS.red, CHART_COLORS.red, CHART_COLORS.gray];
const AGE_COLORS = [CHART_COLORS.yellow, CHART_COLORS.orange, CHART_COLORS.orange, CHART_COLORS.red, CHART_COLORS.red];
const CARD_COLORS: Record<string, string> = { OK: CHART_COLORS.green, COVERED: CHART_COLORS.teal, FAILING: CHART_COLORS.orange, NOT_LINKED: CHART_COLORS.purple, EXPIRED: CHART_COLORS.red, NONE: CHART_COLORS.gray };

export default function MemberAlertsClient({ slug, locationName, timezone, alerts }: { slug: string; locationName: string; timezone: string; alerts: MemberAlerts }) {
  const { failedPayments: pay, cards, atRisk, failedOpens: opens, top, totals } = alerts;
  const now = new Date(alerts.generatedAt).getTime();

  // Fixed locale and the club's timezone, so the server and the browser print the same text.
  const date = (d: string | null) => (d ? new Intl.DateTimeFormat("en-US", { timeZone: timezone, month: "short", day: "numeric", year: "numeric" }).format(new Date(d)) : "—");
  const dateTime = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(d));
  const shortDay = (ymd: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${ymd}T12:00:00Z`));
  const inDays = (d: string | null) => {
    if (!d) return null;
    const n = Math.round((new Date(d).getTime() - now) / DAY_MS);
    return n < 0 ? "overdue" : n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
  };
  const dollars = (cents: number) => formatMoney(cents).replace(/\.00$/, "");
  const composeHref = (ids: string[]) => `${adminRoutes.loc.marketing.compose(slug)}?memberIds=${ids.join(",")}`;

  const [riskFilter, setRiskFilter] = React.useState<"ALL" | RiskLevel>("ALL");
  const [visitWindow, setVisitWindow] = React.useState<"d30" | "d90" | "d365">("d90");
  const [spendWindow, setSpendWindow] = React.useState<"m12" | "all">("m12");
  const riskRows = riskFilter === "ALL" ? atRisk.rows : atRisk.rows.filter((r) => r.level === riskFilter);
  const lapsed = atRisk.counts.HIGH + atRisk.counts.MEDIUM;
  const visitedPct = totals.activeMembers ? Math.round((totals.visited30 / totals.activeMembers) * 100) : 0;

  const payColumns: Column<FailedPaymentRow>[] = [
    { key: "member", header: "Member", cell: (r) => <Person row={r} slugFallback={slug} /> },
    { key: "owed", header: "Owed", align: "right", cell: (r) => <span className="font-semibold tabular-nums text-apple-red">{formatMoney(r.owedCents)}</span> },
    { key: "invoices", header: "Invoices", align: "right", cell: (r) => <span className="tabular-nums text-apple-text-secondary">{r.invoices}</span> },
    { key: "oldest", header: "Oldest due", cell: (r) => <div className="whitespace-nowrap"><div className="text-apple-text">{date(r.oldestDue)}</div><div className="text-apple-xs text-apple-text-tertiary">{r.daysOverdue === 0 ? "due today" : `${r.daysOverdue} day${r.daysOverdue === 1 ? "" : "s"} overdue`}</div></div> },
    { key: "tries", header: "Tries", align: "right", cell: (r) => <span className="tabular-nums text-apple-text-secondary">{r.attempts || "—"}</span> },
    { key: "reason", header: "Last result", cell: (r) => <span className="text-apple-text-secondary">{r.reason ?? "—"}{r.nextRetryAt && <span className="block text-apple-xs text-apple-text-tertiary">next try {date(r.nextRetryAt)}</span>}</span> },
    { key: "card", header: "Card", cell: (r) => r.cardIssue ? <Badge tone={r.cardIssue === "FAILING" ? "warn" : "danger"} size="sm">{r.cardIssue === "FAILING" ? "Declining" : "No valid card"}</Badge> : <Badge tone="success" size="sm">Valid</Badge> },
  ];

  const cardColumns: Column<CardAlertRow>[] = [
    { key: "member", header: "Member", cell: (r) => <Person row={r} slugFallback={slug} /> },
    { key: "issue", header: "Problem", cell: (r) => <Badge tone={r.issue === "FAILING" ? "warn" : "danger"} size="sm">{r.issueLabel}</Badge> },
    { key: "card", header: "Card on record", cell: (r) => <span className="whitespace-nowrap text-apple-text-secondary">{r.card ?? "None"}</span> },
    { key: "plan", header: "Membership", cell: (r) => <span className="text-apple-text-secondary">{r.plan ?? "—"}{r.plan && r.priceCents != null && <span className="text-apple-text-tertiary"> · {r.priceCents === 0 ? "free" : dollars(r.priceCents)}</span>}</span> },
    { key: "next", header: "Next bill", cell: (r) => r.nextInvoiceDate ? <div className="whitespace-nowrap"><div className="text-apple-text">{date(r.nextInvoiceDate)}</div><div className="text-apple-xs text-apple-text-tertiary">{inDays(r.nextInvoiceDate)}</div></div> : <span className="text-apple-text-tertiary">—</span> },
  ];

  const expiringColumns: Column<ExpiringCardRow>[] = [
    { key: "member", header: "Member", cell: (r) => <Person row={r} slugFallback={slug} /> },
    { key: "card", header: "Card", cell: (r) => <span className="whitespace-nowrap text-apple-text-secondary">{r.card}</span> },
    { key: "expires", header: "Expires", cell: (r) => <Badge tone="warn" size="sm">{r.expires}</Badge> },
    { key: "next", header: "Next bill", cell: (r) => <span className="whitespace-nowrap text-apple-text-secondary">{date(r.nextInvoiceDate)}</span> },
  ];

  const riskColumns: Column<AtRiskRow>[] = [
    { key: "member", header: "Member", cell: (r) => <Person row={r} slugFallback={slug} /> },
    { key: "level", header: "Risk", cell: (r) => <Badge tone={RISK_TONE[r.level]} size="sm">{RISK_LABEL[r.level]}</Badge> },
    { key: "last", header: "Last visit", cell: (r) => r.daysSinceVisit == null ? <span className="font-medium text-apple-red">Never</span> : <div className="whitespace-nowrap"><div className="font-medium tabular-nums text-apple-text">{r.daysSinceVisit} days ago</div><div className="text-apple-xs text-apple-text-tertiary">{date(r.lastVisitAt)}</div></div> },
    { key: "v90", header: "Visits, 90 days", align: "right", cell: (r) => <span className="tabular-nums text-apple-text-secondary">{r.visits90}</span> },
    { key: "plan", header: "Membership", cell: (r) => <span className="text-apple-text-secondary">{r.plan ?? "—"}{r.plan && r.priceCents != null && <span className="text-apple-text-tertiary"> · {r.priceCents === 0 ? "free" : dollars(r.priceCents)}</span>}</span> },
    { key: "joined", header: "Joined", cell: (r) => <span className="whitespace-nowrap text-apple-text-secondary">{date(r.joinDate)}</span> },
    { key: "score", header: "Churn score", align: "right", cell: (r) => r.churnScore == null ? <span className="text-apple-text-tertiary">—</span> : <span className={`tabular-nums ${r.churnScore >= 70 ? "font-semibold text-apple-red" : r.churnScore >= 50 ? "text-apple-orange" : "text-apple-text-secondary"}`}>{r.churnScore}</span> },
  ];

  const openColumns: Column<FailedOpenRow>[] = [
    { key: "member", header: "Member", cell: (r) => <Person row={r} slugFallback={slug} /> },
    { key: "attempts", header: "Refused", align: "right", cell: (r) => <span className="tabular-nums text-apple-text">{r.attempts}</span> },
    { key: "out", header: "No entry after", align: "right", cell: (r) => <span className={`tabular-nums ${r.notLetIn > 0 ? "font-semibold text-apple-red" : "text-apple-text-tertiary"}`}>{r.notLetIn}</span> },
    { key: "last", header: "Last attempt", cell: (r) => <div className="whitespace-nowrap"><div className="text-apple-text">{dateTime(r.lastAt)}</div><div className={`text-apple-xs ${r.lastGotIn ? "text-apple-green" : "text-apple-red"}`}>{r.lastGotIn ? "got in afterwards" : "did not get in"}</div></div> },
    { key: "reason", header: "Usual reason", cell: (r) => <span className="text-apple-text-secondary">{r.topReason}{r.phoneSide && <span className="block text-apple-xs text-apple-text-tertiary">phone setting or distance</span>}</span> },
    { key: "access", header: "Door access", cell: (r) => r.doorAccess ? <Badge tone="success" size="sm">On</Badge> : <Badge tone="warn" size="sm">Off</Badge> },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title="Member alerts" description={`Who needs attention at ${locationName}, and who your best members are`} />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-5">
        <Tile href="#payments" tone="red" icon={<AlertTriangle className="h-4 w-4" />} label="Failed payments" value={dollars(pay.owedCents)} hint={`${pay.members} member${pay.members === 1 ? "" : "s"} · ${pay.invoices} unpaid invoice${pay.invoices === 1 ? "" : "s"}`} />
        <Tile href="#cards" tone="orange" icon={<CreditCard className="h-4 w-4" />} label="No valid card" value={String(cards.rows.length)} hint={`of ${totals.currentMembers} current members${cards.expiringSoon.length ? ` · ${cards.expiringSoon.length} expiring soon` : ""}`} />
        <Tile href="#risk" tone="orange" icon={<UserMinus className="h-4 w-4" />} label="At risk" value={String(lapsed)} hint={`no visit in over 30 days · ${atRisk.counts.WATCH} more to watch`} />
        <Tile href="#doors" tone="blue" icon={<DoorClosed className="h-4 w-4" />} label="Failed door opens" value={String(opens.attempts)} hint={`${opens.members} member${opens.members === 1 ? "" : "s"} in ${opens.days} days · ${opens.notLetIn} didn't get in`} />
        <Tile href="#top" tone="green" icon={<Trophy className="h-4 w-4" />} label="Visited in 30 days" value={`${visitedPct}%`} hint={`${totals.visited30} of ${totals.activeMembers} active members in 30 days`} />
      </div>

      {/* ── Failed payments ── */}
      <Card id="payments" className="scroll-mt-6">
        <CardHeader
          title="Failed payments"
          subtitle={pay.members ? `${dollars(pay.owedCents)} owed by ${pay.members} member${pay.members === 1 ? "" : "s"} on ${pay.invoices} past-due invoice${pay.invoices === 1 ? "" : "s"}` : "No one has a past-due invoice"}
          action={<Link href={adminRoutes.loc.billing.payments(slug)}><Button variant="secondary" size="sm">Open payments</Button></Link>}
        />
        <div className="mt-4 grid gap-x-10 gap-y-6 lg:grid-cols-2">
          <div className="min-w-0">
            <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Owed, by how overdue</h3>
            <BarList rows={pay.byAge.map((b, i) => ({ label: b.bucket, value: b.dollars, color: AGE_COLORS[i], note: b.invoices ? `${b.invoices} invoice${b.invoices === 1 ? "" : "s"}` : undefined }))} format={(n) => `$${n.toLocaleString()}`} />
          </div>
          <div className="min-w-0">
            <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Declines, last 30 days</h3>
            {pay.failedCharges30d.length > 0
              ? <BarList rows={pay.failedCharges30d.map((c) => ({ label: c.reason, value: c.count, color: CHART_COLORS.red }))} />
              : <p className="text-apple-sm text-apple-text-secondary">No card has been declined in the last 30 days.</p>}
            <dl className="mt-5 grid grid-cols-3 gap-3">
              <Stat label="Owed" value={dollars(pay.owedCents)} />
              <Stat label="Members" value={String(pay.members)} />
              <Stat label="Owe with no valid card" value={String(pay.rows.filter((r) => r.cardIssue && r.cardIssue !== "FAILING").length)} />
            </dl>
          </div>
          <div className="min-w-0 lg:col-span-2">
            <AlertTable rows={pay.rows} columns={payColumns} noun="member" empty="Nothing is past due." />
          </div>
        </div>
      </Card>

      {/* ── Cards ── */}
      <Card id="cards" className="scroll-mt-6">
        <CardHeader
          title="Cards on file"
          subtitle={cards.rows.length ? `${cards.rows.length} of ${totals.currentMembers} current members have no card that can be charged` : `All ${totals.currentMembers} current members have a card that can be charged`}
          action={cards.rows.length > 0 ? <Link href={composeHref(cards.rows.map((r) => r.id))}><Button variant="secondary" size="sm" iconLeft={<Mail className="h-4 w-4" />}>Message them</Button></Link> : undefined}
        />
        <div className="mt-4 grid gap-6 lg:grid-cols-3">
          <div className="min-w-0">
            <DonutChart data={cards.breakdown.map((b) => ({ name: b.label, value: b.count, color: CARD_COLORS[b.key] }))} centerValue={String(totals.currentMembers)} centerLabel="Members" height={240} />
            <p className="mt-3 text-apple-xs text-apple-text-secondary">
              Past members and guests: {cards.pastMembers.withValidCard.toLocaleString()} of {cards.pastMembers.total.toLocaleString()} have a valid card on file.
            </p>
          </div>
          <div className="min-w-0 lg:col-span-2">
            <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Valid now, expiring this month or next</h3>
            <AlertTable rows={cards.expiringSoon} columns={expiringColumns} noun="member" empty="No member's card is about to expire." />
          </div>
          <div className="min-w-0 lg:col-span-3">
            <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Members with no card that can be charged</h3>
            <AlertTable rows={cards.rows} columns={cardColumns} noun="member" empty="Every current member has a valid card." />
          </div>
        </div>
      </Card>

      {/* ── At risk ── */}
      <Card id="risk" className="scroll-mt-6">
        <CardHeader
          title="At-risk members"
          subtitle={`${atRisk.counts.HIGH} high, ${atRisk.counts.MEDIUM} medium, ${atRisk.counts.WATCH} to watch${atRisk.monthlyDuesCents ? ` · ${dollars(atRisk.monthlyDuesCents)} a month in dues from members who haven't visited in over 30 days` : ""}`}
          action={riskRows.length > 0 ? <Link href={composeHref(riskRows.map((r) => r.id))}><Button variant="secondary" size="sm" iconLeft={<Mail className="h-4 w-4" />}>Message {riskFilter === "ALL" ? "them" : `${RISK_LABEL[riskFilter].toLowerCase()} risk`}</Button></Link> : undefined}
        />
        <div className="mt-4 grid gap-x-10 gap-y-6 lg:grid-cols-2">
          <div className="min-w-0">
            <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Active members, by time since last visit</h3>
            <BarList rows={atRisk.distribution.map((b, i) => ({ label: b.bucket, value: b.members, color: GAP_COLORS[i] }))} />
          </div>
          <div className="min-w-0">
            <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Risk levels</h3>
            <dl className="grid grid-cols-3 gap-3">
              <Stat label="High · over 60 days" value={String(atRisk.counts.HIGH)} tone="red" />
              <Stat label="Medium · 31–60 days" value={String(atRisk.counts.MEDIUM)} tone="orange" />
              <Stat label="Watch · 15–30 days" value={String(atRisk.counts.WATCH)} />
            </dl>
            <dl className="mt-3 grid grid-cols-3 gap-3">
              <Stat label="Dues a month, high + medium" value={dollars(atRisk.monthlyDuesCents)} />
              <Stat label="Visited in 30 days" value={`${visitedPct}%`} tone="green" />
              <Stat label="Never visited" value={String(atRisk.distribution[atRisk.distribution.length - 1].members)} />
            </dl>
            <p className="mt-4 text-apple-xs text-apple-text-secondary">A member who has never visited is left off for their first two weeks, is on watch until a month after joining, and high after that. The churn score is the admin&apos;s own 0–100 estimate.</p>
          </div>
          <div className="min-w-0 lg:col-span-2">
            <div className="mb-3">
              <Segmented label="Risk level" value={riskFilter} onChange={setRiskFilter} options={[{ key: "ALL", label: `All ${atRisk.rows.length}` }, { key: "HIGH", label: `High ${atRisk.counts.HIGH}` }, { key: "MEDIUM", label: `Medium ${atRisk.counts.MEDIUM}` }, { key: "WATCH", label: `Watch ${atRisk.counts.WATCH}` }]} />
            </div>
            <AlertTable key={riskFilter} rows={riskRows} columns={riskColumns} noun="member" empty="No active member has gone more than two weeks without a visit." />
          </div>
        </div>
      </Card>

      {/* ── Failed door opens ── */}
      <Card id="doors" className="scroll-mt-6">
        <CardHeader
          title="Failed door opens"
          subtitle={opens.attempts ? `${opens.attempts} refused unlock attempt${opens.attempts === 1 ? "" : "s"} by ${opens.members} member${opens.members === 1 ? "" : "s"} in the last ${opens.days} days · ${opens.notLetIn} had an attempt with no entry in the next half hour` : `No refused unlock attempts in the last ${opens.days} days`}
        />
        {opens.attempts > 0 && (
          <div className="mt-4 grid gap-6 lg:grid-cols-3">
            <div className="min-w-0 lg:col-span-2">
              <h3 className="mb-1 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Refused attempts per day</h3>
              <BarChart data={opens.byDay.map((d) => ({ day: shortDay(d.day), notLetIn: d.notLetIn, gotIn: d.gotIn }))} xKey="day" series={[{ key: "notLetIn", label: "No entry afterwards", color: CHART_COLORS.red }, { key: "gotIn", label: "Got in within 30 minutes", color: CHART_COLORS.gray }]} stacked showLegend height={220} />
            </div>
            <div className="min-w-0">
              <h3 className="mb-3 text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Why they were refused</h3>
              <BarList rows={opens.byReason.map((r) => ({ label: r.label, value: r.count, color: CHART_COLORS.blue }))} />
            </div>
            <div className="min-w-0 lg:col-span-3">
              <AlertTable rows={opens.rows} columns={openColumns} noun="member" empty="" />
            </div>
          </div>
        )}
      </Card>

      {/* ── Top members ── */}
      <div id="top" className="grid scroll-mt-6 gap-4 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader title="Most visits" subtitle="Current members, ranked by check-ins" action={<Segmented label="Period" value={visitWindow} onChange={setVisitWindow} options={[{ key: "d30", label: "30 days" }, { key: "d90", label: "90 days" }, { key: "d365", label: "12 months" }]} />} />
          <div className="mt-4">
            <Ranked rows={top.attendance[visitWindow]} slug={slug} color={CHART_COLORS.blue} format={(n) => `${n} visit${n === 1 ? "" : "s"}`} empty="No visits in this period." />
          </div>
        </Card>
        <Card>
          <CardHeader title="Highest spend" subtitle="Current members, by payments net of refunds" action={<Segmented label="Period" value={spendWindow} onChange={setSpendWindow} options={[{ key: "m12", label: "12 months" }, { key: "all", label: "All time" }]} />} />
          <div className="mt-4">
            <Ranked rows={top.spend[spendWindow]} slug={slug} color={CHART_COLORS.green} format={(n) => dollars(n)} empty="No payments in this period." />
          </div>
        </Card>
      </div>
    </div>
  );
}
