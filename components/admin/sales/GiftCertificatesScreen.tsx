// components/admin/sales/GiftCertificatesScreen.tsx
"use client";
/**
 * Gift certificates sold on the public gift page: a membership for a number of
 * months, or a day pass, bought for someone else. The recipient redeems one by
 * signing up with the mobile number it was bought for. Here the team can see
 * who bought each one, who it is for and whether it has been redeemed, resend
 * or reprint a certificate, fix the recipient's number, or close one that was
 * handled by hand. Shown under both Members and Sales in the menu.
 */
import React from "react";
import Link from "next/link";
import { Ban, CheckCircle2, Download, ExternalLink, Gift, Mail, Search } from "lucide-react";
import { Badge, Button, DataTable, Drawer, Input, Modal, PageHeader, formatMoney, useToast, type Column } from "@/components/ui";
import { adminRoutes } from "@/lib/admin/routes";
import type { GiftAdminRow } from "@/services/gift.service";
import { posFetch, qs } from "./api";

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");

function StatusPill({ g }: { g: GiftAdminRow }) {
  if (g.status === "UNCONFIRMED") return <Badge tone="danger" size="sm">Check the payment</Badge>;
  if (g.status === "PAID") return <Badge tone="info" size="sm">Not redeemed yet</Badge>;
  if (g.status === "REDEEMED") return <Badge tone="success" size="sm">Redeemed</Badge>;
  if (g.status === "REFUNDED") return <Badge tone="danger" size="sm">Refunded</Badge>;
  if (g.status === "EXPIRED") return <Badge tone="warn" size="sm">Expired</Badge>;
  return <Badge tone="muted" size="sm">Cancelled</Badge>;
}

type Filter = "all" | "waiting" | "redeemed" | "closed" | "check";

/** Which list a certificate belongs in. "waiting" = bought and paid for, the recipient can still redeem it. */
function filterOf(g: GiftAdminRow): Exclude<Filter, "all"> {
  if (g.status === "UNCONFIRMED") return "check";
  if (g.status === "PAID") return "waiting";
  if (g.status === "REDEEMED") return "redeemed";
  return "closed";
}

const EMPTY: Record<Filter, string> = {
  all: "No gift certificates have been sold yet.",
  waiting: "Nobody is waiting to redeem a gift right now.",
  redeemed: "No gift certificates have been redeemed yet.",
  closed: "No gift certificates have been refunded, cancelled or left to expire.",
  check: "No payments need checking.",
};

export function GiftCertificatesScreen({ slug, initialSearch = "" }: { slug: string; initialSearch?: string }) {
  const [rows, setRows] = React.useState<GiftAdminRow[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [q, setQ] = React.useState(initialSearch);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState<Filter>("all");

  const load = React.useCallback(async () => {
    try {
      const r = await posFetch<{ giftCertificates: GiftAdminRow[] }>(`/api/admin/gift-certificates${qs({ locationSlug: slug })}`);
      setRows(r.giftCertificates);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load gift certificates");
    }
  }, [slug]);
  React.useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const needle = q.trim().toLowerCase();
  const digits = needle.replace(/\D/g, "");
  const counts = { all: rows?.length ?? 0, waiting: 0, redeemed: 0, closed: 0, check: 0 };
  for (const g of rows ?? []) counts[filterOf(g)] += 1;
  const filters: { key: Filter; label: string }[] = [
    { key: "all", label: "All" },
    { key: "waiting", label: "Can still redeem" },
    { key: "redeemed", label: "Redeemed" },
    { key: "closed", label: "Refunded, cancelled or expired" },
    ...(counts.check > 0 ? [{ key: "check" as const, label: "Payment to check" }] : []),
  ];
  // "Payment to check" disappears once the last one is dealt with: fall back to everything.
  const activeFilter: Filter = filter === "check" && counts.check === 0 ? "all" : filter;
  const shown = (rows ?? []).filter((g) => activeFilter === "all" || filterOf(g) === activeFilter).filter((g) => !needle || [g.number, g.recipientName, g.buyerName, g.buyerEmail, g.what].some((v) => v.toLowerCase().includes(needle)) || (digits.length >= 3 && g.recipientPhone.replace(/\D/g, "").includes(digits)));
  const waiting = (rows ?? []).filter((g) => g.status === "PAID");
  const selected = rows?.find((g) => g.id === selectedId) ?? null;

  const columns: Column<GiftAdminRow>[] = [
    { key: "number", header: "No.", cell: (g) => <span className="whitespace-nowrap font-mono text-apple-sm">{g.number}</span> },
    { key: "bought", header: "Bought", cell: (g) => <span className="whitespace-nowrap text-apple-text-secondary">{day(g.createdAt)}</span> },
    { key: "what", header: "Gift", cell: (g) => <span className="font-medium">{g.what}</span> },
    { key: "for", header: "Gift for", cell: (g) => <div className="min-w-0"><div className="truncate">{g.recipientName}</div><div className="truncate text-apple-xs text-apple-text-tertiary">{g.recipientPhone}</div></div> },
    { key: "from", header: "Bought by", cell: (g) => <div className="min-w-0"><div className="truncate">{g.buyerName}</div><div className="truncate text-apple-xs text-apple-text-tertiary">{g.buyerEmail}</div></div> },
    { key: "paid", header: "Paid", align: "right", cell: (g) => <div><span className="tabular-nums">{formatMoney(g.totalCents)}</span>{g.discountName && <div className="whitespace-nowrap text-apple-xs text-apple-text-tertiary">with discount</div>}</div> },
    { key: "status", header: "Status", cell: (g) => <div><StatusPill g={g} />{g.status === "REDEEMED" && g.redeemedAt && <div className="mt-0.5 text-apple-xs text-apple-text-tertiary">{day(g.redeemedAt)}{g.redeemedAs === "CREDIT" ? ` · ${g.creditCents > 0 ? `${formatMoney(g.creditCents)} left` : "all used"}` : ""}</div>}{g.status === "PAID" && g.expiresAt && <div className="mt-0.5 whitespace-nowrap text-apple-xs text-apple-text-tertiary">Redeem by {day(g.expiresAt)}</div>}</div> },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Gift certificates"
        description="Memberships and day passes bought as gifts on the gift page: who bought each one, who it is for, and whether it has been redeemed. The recipient redeems by ticking Redeem Gift on the signup form with the mobile number it was bought for."
        meta={rows && <><Badge tone="muted">{rows.filter((g) => g.status !== "UNCONFIRMED").length} sold</Badge><Badge tone="info">{waiting.length} not redeemed yet</Badge>{rows.some((g) => g.status === "UNCONFIRMED") && <Badge tone="danger">{rows.filter((g) => g.status === "UNCONFIRMED").length} to check</Badge>}</>}
        actions={<a href="/gift" target="_blank" rel="noopener"><Button variant="secondary" iconLeft={<ExternalLink className="h-4 w-4" />}>Open the gift page</Button></a>}
      />
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show">
        {filters.map((f) => {
          const on = activeFilter === f.key;
          return (
            <button key={f.key} type="button" aria-pressed={on} data-testid={`gift-filter-${f.key}`} onClick={() => setFilter(f.key)}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-apple-pill border px-3 py-1.5 text-apple-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30 ${on ? "border-apple-blue bg-apple-blue text-white" : "border-apple-border bg-white text-apple-text hover:bg-apple-fill-secondary"}`}>
              {f.label}
              <span className={`tabular-nums text-apple-xs ${on ? "text-white/80" : "text-apple-text-tertiary"}`}>{rows ? counts[f.key] : ""}</span>
            </button>
          );
        })}
      </div>
      <div className="max-w-md"><Input prefix={<Search className="h-4 w-4" />} placeholder="Name, mobile number, email or certificate number…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {error && <div className="rounded-apple border border-apple-red/30 bg-apple-red/5 p-4 text-apple-sm text-apple-red">{error}</div>}
      <DataTable columns={columns} rows={shown} rowKey={(g) => g.id} loading={!rows && !error} onRowClick={(g) => setSelectedId(g.id)} empty={<span className="inline-flex items-center gap-2"><Gift className="h-4 w-4" /> {needle && rows?.length ? "Nothing matches that search." : EMPTY[activeFilter]}</span>} />
      <ManageDrawer key={selected ? `${selected.id}:${selected.recipientName}:${selected.recipientPhone}` : "none"} slug={slug} gift={selected} onClose={() => setSelectedId(null)} onChanged={load} />
    </div>
  );
}

function ManageDrawer({ slug, gift, onClose, onChanged }: { slug: string; gift: GiftAdminRow | null; onClose: () => void; onChanged: () => Promise<void> }) {
  const { toast } = useToast();
  const [busy, setBusy] = React.useState<string | null>(null);
  // The screen gives this a new key whenever another certificate is opened or its recipient is saved, so these start fresh.
  const [name, setName] = React.useState(gift?.recipientName ?? "");
  const [phone, setPhone] = React.useState(gift?.recipientPhone ?? "");
  const [confirm, setConfirm] = React.useState<"mark-used" | "void" | null>(null);
  const [note, setNote] = React.useState("");
  if (!gift) return <Drawer open={false} onClose={onClose}><span /></Drawer>;

  async function act(body: Record<string, unknown>, ok: string) {
    setBusy(String(body.action));
    try {
      await posFetch(`/api/admin/gift-certificates/${encodeURIComponent(gift!.id)}`, { method: "PATCH", body: JSON.stringify({ locationSlug: slug, ...body }) });
      toast({ tone: "success", title: ok });
      setConfirm(null);
      await onChanged();
    } catch (e) {
      toast({ tone: "error", title: "Couldn't do that", description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(null);
    }
  }

  const open = gift.status === "PAID";
  const unconfirmed = gift.status === "UNCONFIRMED";
  const changed = name.trim() !== gift.recipientName || phone.replace(/\D/g, "").slice(-10) !== gift.recipientPhone.replace(/\D/g, "").slice(-10);
  const pdf = `/gift/${encodeURIComponent(gift.token)}/certificate`;

  return (
    <Drawer open onClose={onClose} title={`Gift certificate ${gift.number}`} description={`Bought ${day(gift.createdAt)} by ${gift.buyerName}`} width="md"
      footer={<div className="flex justify-end"><Button variant="secondary" onClick={onClose}>Close</Button></div>}>
      <div className="space-y-6">
        <div className="rounded-apple border border-apple-border p-4">
          <div className="flex items-center justify-between gap-3"><span className="text-apple-base font-semibold text-apple-text">{gift.what}</span><StatusPill g={gift} /></div>
          <div className="mt-1 text-apple-sm text-apple-text-secondary">For {gift.recipientName} · {gift.recipientPhone}</div>
          <div className="text-apple-sm text-apple-text-secondary">From {gift.buyerName} · {gift.buyerEmail}</div>
          <div className="mt-2 text-apple-xs text-apple-text-tertiary">
            Paid {formatMoney(gift.totalCents)}{gift.expiresAt && open ? ` · redeem by ${day(gift.expiresAt)}` : ""}
            {gift.status === "REDEEMED" && gift.redeemedAt ? ` · redeemed ${day(gift.redeemedAt)}${gift.redeemedEndsAt ? `, membership ends ${day(gift.redeemedEndsAt)}` : ""}` : ""}
          </div>
          {gift.discountName && (
            <p className="mt-2 text-apple-sm text-apple-text" data-testid="gift-discount">
              Discount: {gift.discountName} (−{formatMoney(gift.discountCents)}).
              {gift.discountIdRequired ? (gift.status === "REDEEMED" && gift.redeemedAs === "MEMBERSHIP" ? " They uploaded their ID when they redeemed it: check it under ID verification on their account." : gift.status === "PAID" ? " Someone new uploads their ID when they redeem it; an existing member gets what was paid toward their payments, with no ID." : "") : ""}
            </p>
          )}
          {gift.status === "REDEEMED" && gift.redeemedAs === "CREDIT" && (
            <p className="mt-2 text-apple-sm text-apple-text">
              {gift.recipientName} was already a member, so this gift went toward their membership payments. {gift.creditCents > 0 ? `${formatMoney(gift.creditCents)} is still to come off their next payments.` : "It has all been used."}
            </p>
          )}
          {gift.status === "REDEEMED" && gift.redeemedAs === "MANUAL" && <p className="mt-2 text-apple-sm text-apple-text">Marked as used by the team.</p>}
          {gift.redeemedMemberId && <Link href={adminRoutes.loc.members.detail(slug, gift.redeemedMemberId)} className="mt-2 inline-block text-apple-sm font-medium text-apple-blue hover:underline">Open {gift.redeemedMemberName ?? "the member"}&apos;s account</Link>}
          {gift.adminNote && <p className="mt-2 rounded-apple-sm bg-apple-fill-secondary p-2 text-apple-xs text-apple-text-secondary">{gift.adminNote}</p>}
        </div>

        {unconfirmed && (
          <section className="space-y-3 rounded-apple border border-apple-red/30 bg-apple-red/5 p-4">
            <h3 className="text-apple-sm font-semibold text-apple-text">Did this payment go through?</h3>
            <p className="text-apple-xs text-apple-text-secondary">
              We never got a clear answer from the card processor, so the buyer has no certificate yet and was asked not to pay again.
              Look in Square for a payment of {formatMoney(gift.totalCents)} with the reference {gift.number}.
              If it is there, confirm it and the buyer is emailed the certificate. If it isn&apos;t, cancel this and let {gift.buyerName} know ({gift.buyerEmail}) so they can buy it again.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button iconLeft={<CheckCircle2 className="h-4 w-4" />} loading={busy === "confirm-paid"} onClick={() => void act({ action: "confirm-paid" }, "Payment confirmed. The certificate has been emailed to the buyer.")}>The payment is in Square</Button>
              <Button variant="danger" iconLeft={<Ban className="h-4 w-4" />} loading={busy === "void"} onClick={() => void act({ action: "void", note: "No payment found in Square." }, "Certificate cancelled")}>No payment was taken</Button>
            </div>
          </section>
        )}

        {!unconfirmed && <section className="space-y-2">
          <h3 className="text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">The certificate</h3>
          <div className="flex flex-wrap gap-2">
            <a href={pdf} target="_blank" rel="noopener"><Button variant="secondary" iconLeft={<Download className="h-4 w-4" />}>Open the certificate</Button></a>
            <Button variant="secondary" iconLeft={<Mail className="h-4 w-4" />} loading={busy === "resend"} onClick={() => void act({ action: "resend" }, `Emailed to ${gift.buyerEmail}`)}>Email it to the buyer again</Button>
          </div>
        </section>}

        {open && (
          <section className="space-y-3">
            <h3 className="text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Who it is for</h3>
            <p className="text-apple-xs text-apple-text-secondary">The recipient redeems with this mobile number. If the buyer typed it wrong, correct it here, then send the buyer the certificate again so the printed copy matches.</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input label="Recipient's name" value={name} onChange={(e) => setName(e.target.value)} />
              <Input label="Recipient's mobile number" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
            <Button variant="secondary" disabled={!changed} loading={busy === "recipient"} onClick={() => void act({ action: "recipient", recipientName: name, recipientPhone: phone }, "Recipient updated")}>Save recipient</Button>
          </section>
        )}

        {open && (
          <section className="space-y-3">
            <h3 className="text-apple-xs font-semibold uppercase tracking-wide text-apple-text-tertiary">Close it by hand</h3>
            <p className="text-apple-xs text-apple-text-secondary">
              The recipient redeems this themselves by ticking &ldquo;Redeem Gift&rdquo; on the signup form, whether or not they are already a member. Only mark it as used if you have honoured the gift some other way (for example, on a family member&apos;s account that someone else pays for).
              To give the money back, refund the sale under <Link href={adminRoutes.loc.sales.list(slug)} className="font-medium text-apple-blue hover:underline">Sales history</Link>; that cancels the certificate too.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" iconLeft={<CheckCircle2 className="h-4 w-4" />} onClick={() => setConfirm("mark-used")}>Mark as used</Button>
              <Button variant="danger" iconLeft={<Ban className="h-4 w-4" />} onClick={() => setConfirm("void")}>Cancel certificate</Button>
            </div>
          </section>
        )}
      </div>

      <Modal open={confirm !== null} onClose={() => !busy && setConfirm(null)}
        title={confirm === "void" ? "Cancel this gift certificate?" : "Mark this gift certificate as used?"}
        description={confirm === "void" ? "It can no longer be redeemed. This doesn't refund the buyer: do that from the sale under Sales history." : "Only do this if you've honoured the gift yourself some other way. It can no longer be redeemed on the signup form."}
        footer={<div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><Button variant="secondary" onClick={() => setConfirm(null)} disabled={!!busy}>Keep as it is</Button><Button variant={confirm === "void" ? "danger" : "primary"} loading={!!busy} onClick={() => confirm && void act({ action: confirm, note }, confirm === "void" ? "Certificate cancelled" : "Marked as used")}>{confirm === "void" ? "Cancel certificate" : "Mark as used"}</Button></div>}>
        <Input label="Note (optional, kept with the certificate)" value={note} onChange={(e) => setNote(e.target.value)} placeholder={confirm === "void" ? "Bought by mistake" : "Added 2 free months to their membership"} />
      </Modal>
    </Drawer>
  );
}
