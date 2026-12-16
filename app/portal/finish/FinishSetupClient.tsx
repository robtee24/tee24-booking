"use client";

/**
 * "Finish setting up": a family member who was added with only their mobile
 * number fills in everything else a member needs (name, email, date of birth,
 * sex, photo, signed waiver). Under 18, a parent or guardian signs for them.
 */
import React, { useMemo, useState } from "react";
import { Camera, CheckCircle2, RefreshCw } from "lucide-react";
import { Button, Card, CardHeader, Input, Money, Select } from "@/components/ui";
import { SignaturePad, type SignaturePadHandle } from "@/components/portal/SignaturePad";
import { TEE24_APP_STORE_URL, TEE24_GOOGLE_PLAY_URL } from "@/lib/system-templates";
import { ageFromDob, escapeHtml, fileToPhotoDataUrl, formatPhone } from "@/app/signup/[formSlug]/photo-utils";
import type { FamilySetupResult, FamilySetupView } from "@/services/family-invite.service";

const GUARDIAN_PAD = "__guardian__";

export function FinishSetupClient({ view, canEdit }: { view: FamilySetupView; canEdit: boolean }) {
  const [firstName, setFirstName] = useState(view.firstName);
  const [lastName, setLastName] = useState(view.lastName);
  const [email, setEmail] = useState(view.email);
  const [dob, setDob] = useState(view.dob);
  const [gender, setGender] = useState(view.gender);
  const [photo, setPhoto] = useState<string | null>(null);
  const [guardianName, setGuardianName] = useState("");
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const photoInputRef = React.useRef<HTMLInputElement>(null);
  const sigRefs = React.useRef<Record<string, SignaturePadHandle | null>>({});
  const [sigEmpty, setSigEmpty] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<FamilySetupResult | null>(null);

  const need = (f: string) => view.requiredFields.includes(f);
  const photoRequired = need("photo");
  const age = ageFromDob(dob);
  const isMinor = age !== null && age < 18;
  const name = `${firstName} ${lastName}`.trim();
  // Under 18 with no waiver to sign: the parent or guardian still signs once, on a pad of its own.
  const guardianPad = isMinor && view.documents.length === 0;

  const problem = !firstName.trim() || !lastName.trim()
    ? "your first and last name"
    : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
      ? "a valid email address"
      : (need("dob") || dob) && (age === null || age < 0 || age > 120)
        ? "your date of birth"
        : need("gender") && !gender
          ? "sex"
          : photoRequired && !photo
            ? "a profile photo"
            : isMinor && !guardianName.trim()
              ? "your parent or guardian's name"
              : view.documents.some((d) => sigEmpty[d.id] ?? true) || (guardianPad && (sigEmpty[GUARDIAN_PAD] ?? true))
                ? "a signature"
                : null;

  async function onPhotoPicked(file: File | null) {
    if (!file) return;
    setPhotoBusy(true);
    setPhotoError(null);
    try {
      setPhoto(await fileToPhotoDataUrl(file));
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : "Could not read that photo");
    } finally {
      setPhotoBusy(false);
      if (photoInputRef.current) photoInputRef.current.value = "";
    }
  }

  const mergeVars = useMemo(() => {
    const today = new Date().toLocaleDateString();
    return {
      firstName, lastName, fullName: name, memberName: name, name, email, phone: view.phone,
      dob: dob ? new Date(dob + "T00:00:00").toLocaleDateString() : "",
      guardianName: isMinor ? guardianName : "", locationName: view.locationName, businessName: view.locationName, date: today, today,
      address: "", contactName: "", contactPhone: "", contactRelation: "", emergencyContact: "", emergencyPhone: "",
    } as Record<string, string>;
  }, [firstName, lastName, name, email, dob, isMinor, guardianName, view.phone, view.locationName]);
  function renderDoc(d: { name: string; bodyHtml: string }) {
    const vars: Record<string, string> = { ...mergeVars, documentName: d.name };
    return d.bodyHtml
      .replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k: string) => (k in vars ? escapeHtml(vars[k] ?? "") : m))
      .replace(/\{([a-zA-Z_]+)\}/g, (m, k: string) => (k in vars ? escapeHtml(vars[k] ?? "") : m));
  }
  const sigOf = (id: string) => { const pad = sigRefs.current[id]; return pad?.toSvgDataUrl() ?? pad?.toDataUrl() ?? null; };

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const signatures = view.documents.map((d) => ({ documentId: d.id, signatureSvg: sigOf(d.id) }));
      const guardianSignature = guardianPad ? sigOf(GUARDIAN_PAD) : signatures[0]?.signatureSvg ?? null;
      const res = await fetch("/api/portal/finish-setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: firstName.trim(),
          lastName: lastName.trim(),
          email: email.trim(),
          dob,
          gender,
          photoDataUrl: photo,
          signatures,
          guardian: isMinor && guardianSignature ? { name: guardianName.trim(), signatureSvg: guardianSignature } : null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error ?? "Something went wrong");
      setDone(json.result as FamilySetupResult);
      window.scrollTo({ top: 0 });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Card>
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-apple-green" />
          <div className="space-y-3">
            <h1 className="text-apple-xl font-semibold text-apple-text">{done.active ? `You're all set, ${firstName.trim()}` : `Thanks, ${firstName.trim()}. One more step on ${done.holderFirstName}'s side`}</h1>
            {done.active ? (
              <p className="text-apple-sm text-apple-text-secondary">Your {done.planName} membership at {view.locationName} is active. Download the Tee24 app and sign in with this mobile number: it is your door key.</p>
            ) : (
              <p className="text-apple-sm text-apple-text-secondary">Your details are saved. Your {done.planName} membership starts as soon as {done.holderFirstName}&apos;s payment for it goes through; we&apos;ve let them know. Nothing more is needed from you.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <a href={TEE24_APP_STORE_URL} className="rounded-apple-pill bg-[#0b3d2e] px-4 py-2 text-apple-sm font-semibold text-white">Download on the App Store</a>
              <a href={TEE24_GOOGLE_PLAY_URL} className="rounded-apple-pill bg-[#0b3d2e] px-4 py-2 text-apple-sm font-semibold text-white">Get it on Google Play</a>
              <a href="/portal" className="rounded-apple-pill border border-apple-border px-4 py-2 text-apple-sm font-medium text-apple-text">Go to the clubhouse</a>
            </div>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Finish setting up your membership" />
        <p className="mt-2 text-apple-sm text-apple-text-secondary">
          {view.holderName} added you to their membership at {view.locationName}: <strong>{view.planName}</strong> at <Money cents={view.priceCents} /> a {view.cadence}, billed to {view.holderFirstName}. Fill in your details below to activate it. You sign in with {formatPhone(view.phone)}.
        </p>
        {!canEdit && <p className="mt-3 text-apple-sm text-apple-text-tertiary">This is what the member sees. It can&apos;t be filled in while staff are viewing the account.</p>}

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input label="First name" required autoComplete="given-name" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
          <Input label="Last name" required autoComplete="family-name" value={lastName} onChange={(e) => setLastName(e.target.value)} />
          <div className="sm:col-span-2">
            <Input label="Email" type="email" required inputMode="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} hint="Your own address, for receipts and your signed waiver." />
          </div>
          <Input label="Date of birth" type="date" required={need("dob")} max={new Date().toISOString().slice(0, 10)} value={dob} onChange={(e) => setDob(e.target.value)} hint={isMinor ? "Under 18: a parent or guardian signs for you below." : undefined} />
          <Select label="Sex" required={need("gender")} value={gender} onChange={(e) => setGender(e.target.value)}>
            <option value="">Select…</option>
            <option value="MALE">Male</option>
            <option value="FEMALE">Female</option>
            <option value="OTHER">Other</option>
            <option value="UNSPECIFIED">Prefer not to say</option>
          </Select>
          {isMinor && (
            <div className="sm:col-span-2">
              <Input label="Parent or guardian's full name" required value={guardianName} onChange={(e) => setGuardianName(e.target.value)} />
            </div>
          )}
        </div>

        <div className="mt-5">
          <div className="text-apple-sm font-medium text-apple-text">Profile photo{photoRequired ? "" : view.hasPhoto ? " (optional: you already have one)" : " (optional)"}</div>
          <div className="mt-2 flex items-center gap-4">
            <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full border border-apple-border bg-apple-fill-secondary">
              {photo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={photo} alt={name || "You"} className="h-full w-full object-cover" />
              ) : (
                <Camera className="h-6 w-6 text-apple-text-tertiary" />
              )}
            </div>
            <div className="space-y-1">
              <input ref={photoInputRef} type="file" accept="image/*" capture="user" className="hidden" onChange={(e) => void onPhotoPicked(e.target.files?.[0] ?? null)} />
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" iconLeft={photo ? <RefreshCw className="h-4 w-4" /> : <Camera className="h-4 w-4" />} loading={photoBusy} onClick={() => photoInputRef.current?.click()}>
                  {photo ? "Change photo" : "Take or upload a photo"}
                </Button>
                {photo && <Button variant="ghost" size="sm" onClick={() => setPhoto(null)}>Remove</Button>}
              </div>
              <p className="text-apple-xs text-apple-text-tertiary">A clear photo of your face. Staff use it to recognise you at the club.</p>
              {photoError && <p className="text-apple-xs text-apple-red">{photoError}</p>}
            </div>
          </div>
        </div>
      </Card>

      {view.documents.map((d) => (
        <Card key={d.id}>
          <CardHeader title={d.name} />
          <div
            className="prose prose-sm mt-3 max-h-72 max-w-none overflow-y-auto rounded-apple border border-apple-border bg-white px-4 py-3 text-apple-text [&_h1]:text-apple-lg [&_h2]:text-apple-base [&_p]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5"
            dangerouslySetInnerHTML={{ __html: renderDoc(d) || "<p>(This document has no content.)</p>" }}
          />
          <div className="mt-3">
            <SignaturePad
              ref={(h) => { sigRefs.current[d.id] = h; }}
              label={isMinor ? `${guardianName.trim() || "Parent / guardian"}: sign for ${firstName.trim() || "this member"}` : `${firstName.trim() || "Member"}: sign here`}
              onChange={(empty) => setSigEmpty((s) => ({ ...s, [d.id]: empty }))}
            />
          </div>
        </Card>
      ))}

      {guardianPad && (
        <Card>
          <CardHeader title="Parent or guardian signature" />
          <div className="mt-3">
            <SignaturePad
              ref={(h) => { sigRefs.current[GUARDIAN_PAD] = h; }}
              label={`${guardianName.trim() || "Parent / guardian"}: sign for ${firstName.trim() || "this member"}`}
              onChange={(empty) => setSigEmpty((s) => ({ ...s, [GUARDIAN_PAD]: empty }))}
            />
          </div>
        </Card>
      )}

      <Card>
        <p className="text-apple-sm text-apple-text-secondary">
          You won&apos;t be charged. When you finish, {view.holderFirstName} is billed for the rest of their current billing period, and your membership and door access start.
        </p>
        {error && <p className="mt-3 text-apple-sm text-apple-red">{error}</p>}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
          {problem && <span className="text-apple-xs text-apple-text-tertiary">Still needed: {problem}</span>}
          <Button onClick={() => void submit()} loading={busy} disabled={!!problem || !canEdit}>Finish &amp; activate</Button>
        </div>
      </Card>
    </div>
  );
}
