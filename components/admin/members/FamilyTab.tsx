"use client";

import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Crown, MessageSquare, Pencil, Plus, Search, Smartphone, Trash2, Users } from "lucide-react";
import { adminRoutes } from "@/lib/admin/routes";
import { Badge, Button, Card, CardHeader, EmptyState, Input, Modal, Money, Select, StatusBadge, useToast } from "@/components/ui";
import { Avatar, ErrorBanner, LoadingRows, ageFromDob, api, errMsg } from "./shared";

type FamMember = { id: string; memberId: string; role: string; isPrimary: boolean; firstName: string; lastName: string; email: string; phone: string; status: string; photoUrl: string | null; dob: string | null; subscription: { planName: string; status: string } | null; hasSharedCard: boolean; /** Added with only a mobile number and not finished setting up yet. */ setup?: { planName: string; priceCents: number; billedToMemberId: string | null; sentAt: string | null } | null ; /** Finished setting up; their membership starts when the account holder's payment for them goes through. */ awaitingPayment?: { planName: string } | null };
type Family = { id: string; name: string; primaryMemberId: string | null; balanceCents: number; sharedCards: { id: string; memberId: string; brand: string | null; last4: string | null }[]; members: FamMember[] };
type SearchRow = { id: string; firstName: string; lastName: string; email: string; status: string };

type InvitePlan = { id: string; name: string; priceCents: number; fullPriceCents: number; percentOff: number; slotsLeft: number };
type InviteOptions = { available: false; reason: string } | { available: true; holderName: string; holderPlanName: string; cadence: string; plans: InvitePlan[] };
type TextResult = { sent: boolean; error: string | null };
type InviteResult = { planName: string; phone: string; existingName: string | null; text: TextResult };

const ROLES = ["SPOUSE", "CHILD", "PARENT", "GUARDIAN", "OTHER"];
const prettyPhone = (p: string) => { const d = p.replace(/\D/g, "").slice(-10); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p; };

export function FamilyTab({ slug, memberId }: { slug: string; memberId: string }) {
  const { toast } = useToast();
  const router = useRouter();
  const [family, setFamily] = React.useState<Family | null | undefined>(undefined);
  const [error, setError] = React.useState<string | null>(null);
  const [modal, setModal] = React.useState<null | { kind: "create" } | { kind: "add" } | { kind: "invite" } | { kind: "rename" } | { kind: "role"; m: FamMember }>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(() => {
    setError(null);
    api<{ family: Family | null }>(`/api/admin/family?memberId=${memberId}`).then((r) => setFamily(r.family)).catch((e) => setError(errMsg(e)));
  }, [memberId]);
  React.useEffect(load, [load]);

  async function run(fn: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await fn();
      toast({ tone: "success", title: success });
      setModal(null);
      load();
      router.refresh();
    } catch (e) {
      toast({ tone: "error", title: "Action failed", description: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }

  /** Add a family member from their mobile number, or text the link again. Says whether the text went out. */
  async function invite(holderId: string, body: Record<string, unknown>) {
    setBusy(true);
    try {
      const r = await api<{ result?: InviteResult; text?: TextResult }>(`/api/admin/members/${holderId}/family-invite`, { method: "POST", json: body });
      const text = r.result?.text ?? r.text;
      const added = r.result ? `${r.result.existingName ?? "Family member"} added on ${r.result.planName}` : null;
      if (text?.sent) toast({ tone: "success", title: added ?? "Text sent", description: added ? `A text with the link to finish setting up is on its way to ${prettyPhone(r.result!.phone)}.` : "The link to finish setting up is on its way." });
      else toast({ tone: "error", title: added ? `${added}, but the text was not sent` : "The text was not sent", description: `${text?.error ?? "Unknown error"}${added ? " Use Resend text to try again." : ""}` });
      setModal(null);
      load();
      router.refresh();
    } catch (e) {
      toast({ tone: "error", title: "Action failed", description: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }
  const inviteModal = modal?.kind === "invite" && <InviteByPhoneModal memberId={memberId} busy={busy} onClose={() => setModal(null)} onSubmit={(b) => void invite(memberId, b)} />;

  if (error) return <ErrorBanner message={error} onRetry={load} />;
  if (family === undefined) return <LoadingRows n={2} />;

  if (!family) {
    return (
      <div className="space-y-4">
        <h2 className="text-apple-lg font-semibold text-apple-text">Family</h2>
        <EmptyState
          icon={<Users className="h-5 w-5" />}
          title="Not part of a family"
          description="Add a family member with just their mobile number: they get a text, fill in their own details and their membership starts, billed to this member. Or create a family group to link people who are already members."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button iconLeft={<Smartphone className="h-4 w-4" />} onClick={() => setModal({ kind: "invite" })}>Add family member by phone</Button>
              <Button variant="secondary" iconLeft={<Plus className="h-4 w-4" />} onClick={() => setModal({ kind: "create" })}>Create family</Button>
            </div>
          }
        />
        {inviteModal}
        {modal?.kind === "create" && (
          <NameModal title="Create family" initial="" busy={busy} onClose={() => setModal(null)} onSubmit={(name) => run(() => api(`/api/admin/family`, { method: "POST", json: { primaryMemberId: memberId, name } }), "Family created")} />
        )}
      </div>
    );
  }

  const me = family.members.find((m) => m.memberId === memberId);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <h2 className="text-apple-lg font-semibold text-apple-text">{family.name}</h2>
          <button type="button" onClick={() => setModal({ kind: "rename" })} className="rounded p-1 text-apple-text-tertiary hover:bg-apple-fill-secondary hover:text-apple-text" aria-label="Rename family"><Pencil className="h-3.5 w-3.5" /></button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button iconLeft={<Smartphone className="h-4 w-4" />} onClick={() => setModal({ kind: "invite" })}>Add by phone</Button>
          <Button variant="secondary" iconLeft={<Plus className="h-4 w-4" />} onClick={() => setModal({ kind: "add" })}>Link existing member</Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Card>
          <div className="text-apple-xs uppercase tracking-wide text-apple-text-tertiary">Shared cards</div>
          {family.sharedCards.length === 0 ? (
            <p className="mt-1 text-apple-sm text-apple-text-tertiary">None — the primary member can mark a card as shared from the portal.</p>
          ) : (
            <ul className="mt-1 text-apple-sm text-apple-text">{family.sharedCards.map((c) => <li key={c.id}>{c.brand ?? "Card"} •••• {c.last4}</li>)}</ul>
          )}
        </Card>
        <Card>
          <div className="text-apple-xs uppercase tracking-wide text-apple-text-tertiary">Family balance</div>
          <Money cents={family.balanceCents} className="mt-1 block text-apple-xl font-semibold text-apple-text" />
        </Card>
      </div>

      <Card padded={false}>
        <div className="px-4 pt-4"><CardHeader title={`Members (${family.members.length})`} /></div>
        <ul className="mt-2 divide-y divide-apple-divider">
          {family.members.map((m) => {
            const age = ageFromDob(m.dob);
            return (
              <li key={m.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <Avatar photoUrl={m.photoUrl} first={m.firstName} last={m.lastName} />
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-apple-sm">
                      {m.memberId === memberId ? (
                        <span className="font-semibold text-apple-text">{m.firstName} {m.lastName}</span>
                      ) : (
                        <Link href={adminRoutes.loc.members.detail(slug, m.memberId)} className="font-semibold text-apple-text hover:underline">{m.firstName} {m.lastName}</Link>
                      )}
                      {m.isPrimary && <Badge tone="info" size="sm"><Crown className="mr-1 inline h-3 w-3" />Primary</Badge>}
                      {!m.isPrimary && <Badge tone="muted" size="sm">{m.role.toLowerCase()}</Badge>}
                      {m.setup ? <Badge tone="warn" size="sm">Waiting for them to finish setting up</Badge> : <StatusBadge status={m.status} size="sm" />}
                    </div>
                    <div className="text-apple-xs text-apple-text-tertiary">
                      {m.setup ? (
                        <>{prettyPhone(m.phone)} · {m.setup.planName} (family) at <Money cents={m.setup.priceCents} />, starts when they finish</>
                      ) : (
                        <>{m.email}{age !== null ? ` · ${age} yrs` : ""}{m.awaitingPayment ? ` · ${m.awaitingPayment.planName} (family) starts when the account holder's payment for it goes through` : m.subscription ? ` · ${m.subscription.planName}` : " · no membership"}{m.hasSharedCard ? " · shares card" : ""}</>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1 sm:justify-end">
                  {m.setup?.billedToMemberId && (
                    <Button size="sm" variant="ghost" iconLeft={<MessageSquare className="h-3.5 w-3.5" />} disabled={busy} onClick={() => void invite(m.setup!.billedToMemberId!, { action: "resend", memberId: m.memberId })}>Resend text</Button>
                  )}
                  {!m.isPrimary && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => void run(() => api(`/api/admin/family/${family.id}`, { method: "PATCH", json: { primaryMemberId: m.memberId } }), "Primary member updated")}>Make primary</Button>
                      <Button size="sm" variant="ghost" onClick={() => setModal({ kind: "role", m })}>Role</Button>
                    </>
                  )}
                  <Button size="sm" variant="ghost" iconLeft={<Trash2 className="h-3.5 w-3.5" />} onClick={() => { if (window.confirm(`Remove ${m.firstName} from the family?`)) void run(() => api(`/api/admin/family/${family.id}?memberId=${m.memberId}`, { method: "DELETE" }), "Removed from family"); }}>
                    Remove
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </Card>

      {me && (
        <div className="text-right">
          <Button variant="danger" size="sm" onClick={() => { if (window.confirm("Dissolve this family group? Members keep their own accounts.")) void run(() => api(`/api/admin/family/${family.id}`, { method: "DELETE" }), "Family dissolved"); }}>
            Dissolve family
          </Button>
        </div>
      )}

      {inviteModal}
      {modal?.kind === "rename" && <NameModal title="Rename family" initial={family.name} busy={busy} onClose={() => setModal(null)} onSubmit={(name) => run(() => api(`/api/admin/family/${family.id}`, { method: "PATCH", json: { name } }), "Family renamed")} />}
      {modal?.kind === "add" && <AddMemberModal slug={slug} exclude={new Set(family.members.map((m) => m.memberId))} busy={busy} onClose={() => setModal(null)} onSubmit={(b) => run(() => api(`/api/admin/family/${family.id}`, { method: "POST", json: b }), "Added to family")} />}
      {modal?.kind === "role" && <RoleModal m={modal.m} busy={busy} onClose={() => setModal(null)} onSubmit={(role) => run(() => api(`/api/admin/family/${family.id}`, { method: "PATCH", json: { memberId: modal.m.memberId, role } }), "Role updated")} />}
    </div>
  );
}

/** Add a family member from nothing but their mobile number and a plan. They fill in the rest themselves. */
function InviteByPhoneModal({ memberId, busy, onClose, onSubmit }: { memberId: string; busy: boolean; onClose: () => void; onSubmit: (b: { phone: string; planId: string; relationship: string }) => void }) {
  const [options, setOptions] = React.useState<InviteOptions | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [phone, setPhone] = React.useState("");
  const [planId, setPlanId] = React.useState("");
  const [role, setRole] = React.useState("SPOUSE");

  React.useEffect(() => {
    let cancelled = false;
    api<{ options: InviteOptions }>(`/api/admin/members/${memberId}/family-invite`)
      .then((r) => {
        if (cancelled) return;
        setOptions(r.options);
        if (r.options.available) setPlanId((r.options.plans.find((p) => p.name === (r.options as { holderPlanName: string }).holderPlanName && p.slotsLeft > 0) ?? r.options.plans.find((p) => p.slotsLeft > 0))?.id ?? "");
      })
      .catch((e) => { if (!cancelled) setLoadError(errMsg(e)); });
    return () => { cancelled = true; };
  }, [memberId]);

  const digits = phone.replace(/\D/g, "").replace(/^1(?=\d{10})/, "");
  const ready = options?.available ? options : null;
  const plan = ready?.plans.find((p) => p.id === planId);
  return (
    <Modal open onClose={onClose} title="Add family member by phone" description="All you need is their mobile number. They get a text with a link, sign in with that number, and fill in their own name, email, photo and waiver." footer={
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button loading={busy} disabled={!ready || digits.length !== 10 || !plan || plan.slotsLeft <= 0} onClick={() => onSubmit({ phone: digits, planId, relationship: role })}>Add &amp; send text</Button>
      </div>
    }>
      {loadError ? (
        <ErrorBanner message={loadError} />
      ) : !options ? (
        <LoadingRows n={2} />
      ) : !options.available ? (
        <p className="rounded-apple-sm bg-apple-fill-secondary p-3 text-apple-sm text-apple-text-secondary">{options.reason}</p>
      ) : !options.plans.some((p) => p.slotsLeft > 0) ? (
        <p className="rounded-apple-sm bg-apple-fill-secondary p-3 text-apple-sm text-apple-text-secondary">
          {options.holderName}&apos;s account has no family places left. That counts family members who have been sent a text and have not finished setting up yet.
        </p>
      ) : (
        <div className="space-y-3">
          <Input label="Their mobile number" type="tel" inputMode="tel" autoFocus placeholder="(555) 555-0123" value={phone} onChange={(e) => setPhone(e.target.value)} hint="Their own number, not the account holder's. It is how they sign in." />
          <Select label="Plan" value={planId} onChange={(e) => setPlanId(e.target.value)}>
            {options.plans.map((p) => (
              <option key={p.id} value={p.id} disabled={p.slotsLeft <= 0}>
                {p.name} — ${(p.priceCents / 100).toFixed(2)} / {options.cadence} ({p.percentOff}% off ${(p.fullPriceCents / 100).toFixed(2)}){p.slotsLeft <= 0 ? " — no family places left" : ""}
              </option>
            ))}
          </Select>
          <Select label="Relationship to the account holder" value={role} onChange={(e) => setRole(e.target.value)}>
            {ROLES.map((r) => <option key={r} value={r}>{r.toLowerCase()}</option>)}
          </Select>
          <p className="rounded-apple-sm bg-apple-fill-secondary p-3 text-apple-xs text-apple-text-secondary">
            Nothing is charged now. When they finish setting up, {options.holderName} is charged for the rest of the current billing period on the card on file, and their membership and door access start. After that{plan ? <> <Money cents={plan.priceCents} /> a {options.cadence}</> : " their price"} is added to {options.holderName}&apos;s regular bill.
          </p>
        </div>
      )}
    </Modal>
  );
}

function NameModal({ title, initial, busy, onClose, onSubmit }: { title: string; initial: string; busy: boolean; onClose: () => void; onSubmit: (name: string) => void }) {
  const [name, setName] = React.useState(initial);
  return (
    <Modal open onClose={onClose} title={title} footer={
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button loading={busy} onClick={() => onSubmit(name.trim())}>Save</Button>
      </div>
    }>
      <Input label="Family name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Smith family" />
    </Modal>
  );
}

function RoleModal({ m, busy, onClose, onSubmit }: { m: FamMember; busy: boolean; onClose: () => void; onSubmit: (role: string) => void }) {
  const [role, setRole] = React.useState(ROLES.includes(m.role) ? m.role : "OTHER");
  return (
    <Modal open onClose={onClose} title={`Role for ${m.firstName}`} footer={
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button loading={busy} onClick={() => onSubmit(role)}>Save</Button>
      </div>
    }>
      <Select label="Role" value={role} onChange={(e) => setRole(e.target.value)}>
        {ROLES.map((r) => <option key={r} value={r}>{r.toLowerCase()}</option>)}
      </Select>
    </Modal>
  );
}

function AddMemberModal({ slug, exclude, busy, onClose, onSubmit }: { slug: string; exclude: Set<string>; busy: boolean; onClose: () => void; onSubmit: (b: { memberId: string; role: string }) => void }) {
  const [q, setQ] = React.useState("");
  const [results, setResults] = React.useState<SearchRow[]>([]);
  const [picked, setPicked] = React.useState<SearchRow | null>(null);
  const [role, setRole] = React.useState("CHILD");
  const [searching, setSearching] = React.useState(false);

  React.useEffect(() => {
    if (q.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => {
      setSearching(true);
      api<{ items: SearchRow[] }>(`/api/admin/members?locationSlug=${encodeURIComponent(slug)}&search=${encodeURIComponent(q.trim())}&pageSize=8`)
        .then((r) => setResults((r.items ?? []).filter((m) => !exclude.has(m.id))))
        .catch(() => setResults([]))
        .finally(() => setSearching(false));
    }, 250);
    return () => clearTimeout(t);
  }, [q, slug, exclude]);

  return (
    <Modal open onClose={onClose} title="Link an existing member" description="Search for someone who already has a record at this location. This only links them to the family; it does not start or change a membership." footer={
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button loading={busy} disabled={!picked} onClick={() => picked && onSubmit({ memberId: picked.id, role })}>Add</Button>
      </div>
    }>
      <div className="space-y-3">
        {picked ? (
          <div className="flex items-center justify-between rounded-apple-sm bg-apple-fill-secondary px-3 py-2 text-apple-sm">
            <span className="text-apple-text">{picked.firstName} {picked.lastName} <span className="text-apple-text-tertiary">· {picked.email}</span></span>
            <button type="button" className="text-apple-xs text-apple-blue" onClick={() => setPicked(null)}>Change</button>
          </div>
        ) : (
          <div>
            <Input prefix={<Search className="h-4 w-4" />} placeholder="Name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
            {(results.length > 0 || searching) && (
              <div className="mt-1 overflow-hidden rounded-apple border border-apple-border">
                {searching && results.length === 0 && <div className="px-3 py-2 text-apple-xs text-apple-text-tertiary">Searching…</div>}
                {results.map((m) => (
                  <button key={m.id} type="button" onClick={() => setPicked(m)} className="flex w-full items-center justify-between px-3 py-2 text-left text-apple-sm hover:bg-apple-fill-secondary">
                    <span className="text-apple-text">{m.firstName} {m.lastName}</span>
                    <span className="text-apple-xs text-apple-text-tertiary">{m.email}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <Select label="Role" value={role} onChange={(e) => setRole(e.target.value)}>
          {ROLES.map((r) => <option key={r} value={r}>{r.toLowerCase()}</option>)}
        </Select>
      </div>
    </Modal>
  );
}
