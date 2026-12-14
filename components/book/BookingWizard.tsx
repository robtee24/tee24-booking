"use client";
/**
 * Website reservation flow: mobile number → time & bay → (new guests: your info)
 * → confirm / checkout. Follows the member app's booking rules; the server
 * decides who the visitor is and what the visit costs (services/web-booking.service).
 */
import React from "react";
import Link from "next/link";
import { fromZonedTime } from "date-fns-tz";
import { CalendarDays, Check, ChevronLeft, Clock, CreditCard, Info, MapPin, ShieldCheck, Users } from "lucide-react";
import { CardForm } from "@/components/payments/CardForm";
import { SignupClient, type SignupBooking, type SignupFormProps } from "@/app/signup/[formSlug]/SignupClient";
import type { SquarePublicConfig } from "@/lib/square";
import type { AvailabilityResult, GroupFullTime } from "@/types/availability";
import type { WebBookingIdentity, WebBookingQuote, WebBookingResult } from "@/services/web-booking.service";
import { GROUP_BAY_LATER_NOTE, SAME_DAY_GROUP_BAY_NOTE, SINGLE_BAY_NOTE, bayKindLabel, groupBaysFullMessage } from "@/lib/bay-rules";
import { addMinutes, bookingDays, bookingWindow, hhmmInTz, hhmmLabel, minutesLabel, money, ymdInTz, ymdLabel } from "@/lib/booking-time";
import { Counter, Notice, Section, Segmented, StepDots, cx } from "./parts";

type Hand = "RH" | "LH";
type Stage = "phone" | "plan" | "signup" | "review" | "done";
type Auth = { phone: string; phoneToken: string; signupPhoneToken: string };
type Availability = AvailabilityResult & { timezone: string; freeBaysByTime?: Record<string, Record<string, number[]>> };
type Confirmed = (WebBookingResult | (SignupBooking & { chargedCents?: number })) & { chargedCents?: number };

export type BookingWizardProps = {
  location: { slug: string; name: string; timezone: string; phone: string | null; address: string | null };
  /** The signup form a new guest completes, loaded on the server. Null when online signup is off for this club. */
  signup: SignupFormProps | null;
  square: SquarePublicConfig;
  staging?: boolean;
};

const AUTH_KEY = "tee24:booking-auth";
const ORDINALS = ["first", "second", "third", "fourth", "fifth"];
const DAY_PARTS = [
  { label: "Early morning", from: "00:00", to: "06:00" },
  { label: "Morning", from: "06:00", to: "12:00" },
  { label: "Afternoon", from: "12:00", to: "17:00" },
  { label: "Evening", from: "17:00", to: "24:00" },
];
const AUTH_MAX_AGE_MS = 25 * 60_000;

function formatPhone(value: string): string {
  const digits = value.replace(/\D/g, "").slice(0, 10);
  if (digits.length < 4) return digits;
  if (digits.length < 7) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

class ApiError extends Error {
  constructor(message: string, public status: number, public code: string | null, public body: Record<string, unknown>) {
    super(message);
  }
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(String(json.error ?? "Something went wrong. Please try again."), res.status, typeof json.code === "string" ? json.code : null, json);
  return json as T;
}

export function BookingWizard({ location, signup, square, staging = false }: BookingWizardProps) {
  const tz = location.timezone;
  const [stage, setStage] = React.useState<Stage>("phone");
  const [auth, setAuth] = React.useState<Auth | null>(null);
  const [identity, setIdentity] = React.useState<WebBookingIdentity | null>(null);
  const [banner, setBanner] = React.useState<{ tone: "info" | "warn" | "error"; text: string } | null>(null);

  // ── Step 1: mobile number ────────────────────────────────────────────────
  const [phoneInput, setPhoneInput] = React.useState("");
  const [code, setCode] = React.useState("");
  const [otp, setOtp] = React.useState<"idle" | "sending" | "sent" | "verifying">("idle");
  const [otpError, setOtpError] = React.useState<string | null>(null);
  const [sentAt, setSentAt] = React.useState(0);
  const [now, setNow] = React.useState(() => Date.now());
  // Every second for the resend countdown; after that the clock only hides times that have passed.
  const tickMs = stage === "phone" ? 1000 : 30_000;
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), tickMs);
    return () => clearInterval(t);
  }, [tickMs]);
  const resendIn = otp === "sent" || otp === "verifying" ? Math.max(0, 30 - Math.floor((now - sentAt) / 1000)) : 0;

  const signOut = React.useCallback((message?: string) => {
    try { window.sessionStorage.removeItem(AUTH_KEY); } catch { /* storage unavailable */ }
    setAuth(null);
    setIdentity(null);
    setStage("phone");
    setOtp("idle");
    setCode("");
    setOtpError(message ?? null);
  }, []);

  const loadIdentity = React.useCallback(async (a: Auth): Promise<WebBookingIdentity | null> => {
    try {
      const r = await post<{ identity: WebBookingIdentity }>("/api/bookings/identity", { phone: a.phone, phoneToken: a.phoneToken, locationSlug: location.slug, staging });
      setIdentity(r.identity);
      return r.identity;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) signOut("For your security, please verify your number again.");
      else setOtpError(e instanceof Error ? e.message : "We couldn't look up that number.");
      return null;
    }
  }, [location.slug, staging, signOut]);

  // A refresh within the verification window picks up where the visitor left off.
  React.useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(AUTH_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as Auth & { at: number };
      if (!saved.phone || !saved.phoneToken || Date.now() - saved.at > AUTH_MAX_AGE_MS) return;
      const a = { phone: saved.phone, phoneToken: saved.phoneToken, signupPhoneToken: saved.signupPhoneToken };
      post<{ identity: WebBookingIdentity }>("/api/bookings/identity", { phone: a.phone, phoneToken: a.phoneToken, locationSlug: location.slug, staging })
        .then((r) => {
          setIdentity(r.identity);
          setAuth(a);
          setStage("plan");
        })
        // An expired verification just means starting again from the number.
        .catch(() => window.sessionStorage.removeItem(AUTH_KEY));
    } catch { /* storage unavailable */ }
  }, [location.slug, staging]);

  async function sendCode() {
    if (phoneInput.replace(/\D/g, "").length !== 10) {
      setOtpError("Enter your 10-digit mobile number.");
      return;
    }
    setOtp("sending");
    setOtpError(null);
    try {
      await post("/api/bookings/otp/start", { phone: phoneInput });
      setOtp("sent");
      setSentAt(Date.now());
      setCode("");
    } catch (e) {
      setOtp("idle");
      setOtpError(e instanceof Error ? e.message : "We couldn't send a code.");
    }
  }

  async function verifyCode(value: string) {
    if (!/^\d{6}$/.test(value) || otp === "verifying") return;
    setOtp("verifying");
    setOtpError(null);
    try {
      const r = await post<{ phone: string; phoneToken: string; signupPhoneToken: string }>("/api/bookings/otp/verify", { phone: phoneInput, code: value });
      const a = { phone: r.phone, phoneToken: r.phoneToken, signupPhoneToken: r.signupPhoneToken };
      try { window.sessionStorage.setItem(AUTH_KEY, JSON.stringify({ ...a, at: Date.now() })); } catch { /* storage unavailable */ }
      setAuth(a);
      const id = await loadIdentity(a);
      if (id) setStage("plan");
      else setOtp("sent");
    } catch (e) {
      setOtp("sent");
      setOtpError(e instanceof ApiError && e.status === 401 ? "That code isn't right, or it has expired. Check the text and try again." : e instanceof Error ? e.message : "We couldn't check that code.");
    }
  }

  // ── Step 2: time & bay ───────────────────────────────────────────────────
  const today = ymdInTz(new Date(now), tz);
  const [date, setDate] = React.useState(() => ymdInTz(new Date(), tz));
  const [additionalMembers, setAdditionalMembers] = React.useState(0);
  const [guestsWanted, setGuestsWanted] = React.useState(0);
  const [handChoice, setHandChoice] = React.useState<Hand | null>(null);
  const [singleMode, setSingleMode] = React.useState(false);
  const [partyHand, setPartyHand] = React.useState<Hand>("RH");
  const [duration, setDuration] = React.useState(60);
  /** The time and bay picked, for the list of times they were picked from. */
  const [choice, setChoice] = React.useState<{ key: string; time: string | null; bay: number | null }>({ key: "", time: null, bay: null });
  /** A time to keep when the party switches from group bays to single bays. */
  const [carryTime, setCarryTime] = React.useState<string | null>(null);
  const [showBays, setShowBays] = React.useState(false);
  const [fullNoticeTime, setFullNoticeTime] = React.useState<string | null>(null);
  const [loaded, setLoaded] = React.useState<{ key: string; availability: Availability | null; error: string | null } | null>(null);
  const [reload, setReload] = React.useState(0);

  // Default to the hand on file; a first-time booker is asked once.
  const savedHand = identity?.member?.handedness ?? null;
  const hand = handChoice ?? savedHand;

  const isMember = identity?.kind === "MEMBER";
  const capacity = identity?.rules.bayCapacity ?? 5;
  const openSeats = capacity - 1;
  const included = identity?.guests.included ?? 0;
  const extraFee = identity?.guests.extraFeeCents ?? 2500;
  const pass = identity?.dayPass ?? null;
  const guestCapFor = (k: "SINGLE" | "GROUP") => (isMember ? included + (identity?.guests.maxExtra[k] ?? 0) : pass?.maxGuests ?? 0);
  // Any party with a guest is two or more, so it plays in a group bay unless it asked for a single bay.
  const guestCap = guestCapFor(singleMode ? "SINGLE" : "GROUP");
  const maxGuests = Math.max(0, Math.min(guestCap, openSeats - additionalMembers));
  const guests = Math.min(guestsWanted, maxGuests);
  const maxAdditional = Math.max(0, openSeats - guests);
  const people = 1 + additionalMembers + guests;
  const kind: "SINGLE" | "GROUP" = people >= 2 && !singleMode ? "GROUP" : "SINGLE";
  // How the bay is set up: a party sharing a single bay says which way they all play.
  const bayHand: Hand | null = kind === "GROUP" ? hand : people >= 2 ? partyHand : hand;
  const timesReady = !!identity && (kind === "GROUP" || !!bayHand);
  const timesKey = `${location.slug}|${date}|${kind}|${kind === "SINGLE" ? bayHand : ""}|${reload}`;

  function setParty(nextAdditional: number, nextGuests: number) {
    setAdditionalMembers(nextAdditional);
    setGuestsWanted(nextGuests);
    setCarryTime(null);
    if (1 + nextAdditional + nextGuests < 2) setSingleMode(false);
  }

  React.useEffect(() => {
    if (!timesReady) return;
    let cancelled = false;
    const [slug, day, k, h] = timesKey.split("|");
    const q = new URLSearchParams({ locationSlug: slug, date: day, kind: k });
    if (h) q.set("hand", h);
    fetch(`/api/bookings/availability?${q}`, { cache: "no-store" })
      .then(async (r) => {
        const json = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(json.error ?? "We couldn't load times.");
        return json.availability as Availability;
      })
      .then((a) => !cancelled && setLoaded({ key: timesKey, availability: a, error: null }))
      .catch((e) => !cancelled && setLoaded({ key: timesKey, availability: null, error: e instanceof Error ? e.message : "We couldn't load times." }));
    return () => {
      cancelled = true;
    };
  }, [timesReady, timesKey]);

  const current = timesReady && loaded?.key === timesKey ? loaded : null;
  const availability = current?.availability ?? null;
  const loadingTimes = timesReady && !current;
  const timesError = current?.error ?? null;

  const bayInfo = (n: number | null) => availability?.bays?.find((b) => b.number === n) ?? null;
  const isGroupBay = (n: number | null) => bayInfo(n)?.kind === "GROUP";
  const bayLabel = (n: number | null) => {
    const info = bayInfo(n);
    return info ? bayKindLabel(info) : "";
  };
  // A single booking for today may use a group bay (lib/bay-rules). The server says which day counts as today.
  const sameDay = availability?.sameDay ?? date === today;
  const solo = people === 1;
  const clubHasGroupBays = !!availability?.bays?.some((b) => b.kind === "GROUP");
  const freeBaysAt = (t: string): number[] => availability?.freeBaysByTime?.[String(duration)]?.[t] ?? [];

  const nowHm = hhmmInTz(new Date(now), tz);
  const upcoming = React.useCallback((t: string) => date !== today || t > nowHm, [date, today, nowHm]);
  const openTimes = React.useMemo(() => (availability?.startTimes[duration] ?? []).filter(upcoming), [availability, duration, upcoming]);
  const fullTimes = React.useMemo(
    () => (kind === "GROUP" ? (availability?.groupFullTimes?.[duration] ?? []).filter((t) => upcoming(t.time) && !openTimes.includes(t.time)) : []),
    [availability, duration, kind, upcoming, openTimes],
  );
  // `groupBay`: a single who picks this time is put in a group bay, because no single bay for their hand is open then.
  const grid = [
    ...openTimes.map((t) => ({ time: t, full: null as GroupFullTime | null, groupBay: kind === "SINGLE" && isGroupBay(freeBaysAt(t)[0] ?? null) })),
    ...fullTimes.map((f) => ({ time: f.time, full: f as GroupFullTime | null, groupBay: false })),
  ].sort((a, b) => a.time.localeCompare(b.time));
  const anyGroupBayTimes = grid.some((g) => g.groupBay);
  const fullNotice = fullTimes.find((f) => f.time === fullNoticeTime) ?? null;

  // A pick only counts for the list it was made from, and only while that time is still open.
  const wantedTime = choice.key === timesKey ? choice.time : carryTime;
  const time = wantedTime && openTimes.includes(wantedTime) ? wantedTime : null;
  const pickedBay = choice.key === timesKey && choice.time === time ? choice.bay : null;

  function pickTime(t: string | null) {
    setChoice({ key: timesKey, time: t, bay: null });
    setCarryTime(null);
    setShowBays(false);
    setFullNoticeTime(null);
  }
  function pickBay(n: number) {
    setChoice({ key: timesKey, time, bay: n });
    setShowBays(false);
  }

  const window_ = time ? bookingWindow(date, time, duration) : null;
  const startUtc = time ? fromZonedTime(`${date}T${time}:00`, tz) : null;
  const freeBays = time ? freeBaysAt(time) : [];
  const bay = pickedBay != null && freeBays.includes(pickedBay) ? pickedBay : freeBays[0] ?? null;
  /** In a group bay without asking for one: no single bay for their hand is open at this time. */
  const putInGroupBay = kind === "SINGLE" && isGroupBay(bay) && pickedBay !== bay;
  /** In a single bay, with a group bay open at the same time that they could take instead. */
  const openGroupBay = kind === "SINGLE" && !isGroupBay(bay) ? freeBays.find(isGroupBay) ?? null : null;

  const passCovers = !!identity?.pass && !!startUtc && startUtc.getTime() >= new Date(identity.pass.validFrom).getTime() && startUtc.getTime() <= new Date(identity.pass.validThrough).getTime();
  const guestTierTotal = (n: number) => (pass?.guestTiersCents ?? []).slice(0, n).reduce((s, c) => s + c, 0);
  const paidGuests = isMember ? Math.max(0, guests - included) : 0;
  const guestPrice = isMember ? paidGuests * extraFee : passCovers ? 0 : guestTierTotal(guests);
  const endLabel = time ? hhmmLabel(addMinutes(time, duration).time) : "";
  const summary = time ? `${ymdLabel(date)} · ${hhmmLabel(time)} – ${endLabel}${bay ? ` · Bay ${bay}` : ""}` : "";

  function reservation() {
    return {
      locationSlug: location.slug,
      startLocal: window_!.startLocal,
      endLocal: window_!.endLocal,
      partyKind: kind,
      handedness: (bayHand ?? "RH") as Hand,
      memberHandedness: hand,
      // Only send a bay the visitor chose themselves; otherwise the server assigns the best one.
      bayNumber: pickedBay != null && pickedBay === bay ? bay : null,
      additionalMembers,
    };
  }

  function seeSingleBays(h: Hand, keepTime: string | null) {
    setCarryTime(keepTime);
    setPartyHand(h);
    setSingleMode(true);
    setFullNoticeTime(null);
  }

  // ── Step 3: confirm / checkout ───────────────────────────────────────────
  const [quote, setQuote] = React.useState<WebBookingQuote | null>(null);
  const [working, setWorking] = React.useState(false);
  const [ack, setAck] = React.useState(false);
  const [newCard, setNewCard] = React.useState(false);
  const [payError, setPayError] = React.useState<string | null>(null);
  const [confirmed, setConfirmed] = React.useState<Confirmed | null>(null);

  /** Errors that mean "that slot is gone": back to the time picker with fresh availability. */
  function backToTimes(text: string, tone: "warn" | "info" = "warn") {
    setBanner({ tone, text });
    setStage("plan");
    setQuote(null);
    setReload((n) => n + 1);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function handleFailure(e: unknown) {
    if (!(e instanceof ApiError)) {
      setPayError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
      return;
    }
    if (e.status === 401) return signOut("For your security, please verify your number again.");
    if (e.code === "CARD_DECLINED" || e.code === "CARD_REQUIRED") {
      setNewCard(true);
      setPayError(e.message);
      return;
    }
    if (e.code === "PAID_NO_BAY") {
      if (auth) void loadIdentity(auth);
      return backToTimes(e.message, "info");
    }
    if (e.code === "BAY_TAKEN" || e.code === "NO_BAY_AVAILABLE" || e.code === "IN_THE_PAST") return backToTimes(e.code === "BAY_TAKEN" ? "That bay was just taken. Pick another bay or time." : e.code === "IN_THE_PAST" ? e.message : "That time just filled. Pick another one.");
    if (e.code === "SIGNUP_REQUIRED") {
      setStage("signup");
      return;
    }
    setPayError(e.message);
  }

  async function goToReview() {
    if (!auth || !window_) return;
    setBanner(null);
    if (identity?.kind === "NEW") {
      setStage("signup");
      window.scrollTo({ top: 0 });
      return;
    }
    setWorking(true);
    setPayError(null);
    try {
      const r = await post<{ quote: WebBookingQuote }>("/api/bookings/quote", { ...auth, ...reservation(), guests });
      setQuote(r.quote);
      setAck(false);
      setNewCard(!r.quote.card);
      setStage("review");
      window.scrollTo({ top: 0 });
    } catch (e) {
      if (e instanceof ApiError && e.status !== 401 && !["BAY_TAKEN", "NO_BAY_AVAILABLE", "IN_THE_PAST", "SIGNUP_REQUIRED"].includes(e.code ?? "")) setBanner({ tone: "error", text: e.message });
      else handleFailure(e);
    } finally {
      setWorking(false);
    }
  }

  async function book(card?: { sourceId: string; verificationToken: string | null }) {
    if (!auth || !window_) return;
    setWorking(true);
    setPayError(null);
    try {
      const r = await post<{ booking: WebBookingResult }>("/api/bookings", { ...auth, ...reservation(), guests, acknowledged: ack, sourceId: card?.sourceId ?? null, verificationToken: card?.verificationToken ?? null });
      setConfirmed(r.booking);
      setStage("done");
      window.scrollTo({ top: 0 });
    } catch (e) {
      handleFailure(e);
      // The card form shows its own message when the handler throws.
      if (card && e instanceof ApiError && (e.code === "CARD_DECLINED" || e.code === "CARD_REQUIRED")) throw e;
    } finally {
      setWorking(false);
    }
  }

  /** New guest finished the signup form. Usually the bay is already reserved. */
  async function afterSignup(result: { paid: boolean; booking?: SignupBooking; bookingError?: string }) {
    if (result.booking) {
      setConfirmed(result.booking);
      setStage("done");
      window.scrollTo({ top: 0 });
      return;
    }
    if (!auth) return;
    await loadIdentity(auth);
    if (!result.paid) return backToTimes("Your account is set up. Payment for this club is taken at the front desk, so give us a call to finish your reservation.", "info");
    // Paid, but the bay wasn't reserved with it (another card was needed, or the bay went): reserve on the new pass.
    try {
      const r = await post<{ booking: WebBookingResult }>("/api/bookings", { ...auth, ...reservation(), guests, acknowledged: true });
      setConfirmed(r.booking);
      setStage("done");
      window.scrollTo({ top: 0 });
    } catch {
      backToTimes("You're all set up and your pass is paid, but that bay was just taken. Pick another time on the same day and you won't be charged again.", "info");
    }
  }

  function bookAnother() {
    setConfirmed(null);
    setQuote(null);
    pickTime(null);
    setBanner(null);
    setStage("plan");
    setReload((n) => n + 1);
    if (auth) void loadIdentity(auth);
  }

  const steps = identity?.kind === "NEW" ? ["Your number", "Time & bay", "Your info", "Checkout"] : ["Your number", "Time & bay", quote?.mode === "DAY_PASS" || identity?.kind === "GUEST" ? "Checkout" : "Confirm"];
  const stepIndex = stage === "phone" ? 0 : stage === "plan" ? 1 : stage === "signup" ? 2 : stage === "review" ? 2 : steps.length;
  // Today through the same date next month: one calendar month to scroll through.
  const days = bookingDays(today);
  const durations = identity?.rules.durations ?? [30, 60, 90, 120, 150, 180];
  const needsAck = !!quote && (quote.dueNowCents > 0 || quote.dueAtStartCents > 0);
  const canContinue = !!time && !!bay && !!hand && !working;

  return (
    <div className="min-h-screen bg-gradient-to-b from-brand-50/70 via-apple-bg to-apple-bg pb-28 sm:pb-16">
      <header className="border-b border-apple-border/70 bg-white/80 backdrop-blur">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3 px-4 py-3">
          <Link href="/" className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/tee24-logo.png" alt="Tee24 Indoor Golf Center" className="h-9 w-auto" />
          </Link>
          <div className="text-right">
            <p className="text-apple-sm font-semibold text-apple-text">{location.name}</p>
            <Link href="/" className="text-apple-xs text-apple-text-secondary hover:text-apple-blue">Change club</Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 pt-6">
        {stage !== "done" && (
          <>
            <h1 className="text-apple-2xl font-semibold tracking-tight text-apple-text">Reserve a bay</h1>
            <StepDots steps={steps} current={stepIndex} className="mt-4" />
          </>
        )}

        {banner && stage !== "done" && <Notice tone={banner.tone} className="mt-5">{banner.text}</Notice>}

        {/* ───────────── Step 1: mobile number ───────────── */}
        {stage === "phone" && (
          <Section className="mt-6" title="Start with your mobile number" subtitle="We'll text you a code, then look up your membership so you see the right guests and pricing.">
            <label className="mt-4 block text-apple-sm font-medium text-apple-text" htmlFor="booking-phone">Mobile number</label>
            <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
              <input
                id="booking-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                placeholder="(555) 123-4567"
                value={phoneInput}
                disabled={otp === "sending" || otp === "verifying"}
                onChange={(e) => {
                  setPhoneInput(formatPhone(e.target.value));
                  setOtpError(null);
                  if (otp !== "idle") setOtp("idle");
                }}
                onKeyDown={(e) => e.key === "Enter" && otp === "idle" && void sendCode()}
                className="input h-12 flex-1 !text-base"
              />
              {otp === "idle" || otp === "sending" ? (
                <button type="button" onClick={sendCode} disabled={otp === "sending" || phoneInput.replace(/\D/g, "").length !== 10} className="btn-primary h-12 shrink-0 !px-6">
                  {otp === "sending" ? "Sending…" : "Text me a code"}
                </button>
              ) : (
                <button type="button" onClick={sendCode} disabled={resendIn > 0 || otp === "verifying"} className="btn-secondary h-12 shrink-0 bg-white disabled:opacity-50">
                  {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend code"}
                </button>
              )}
            </div>

            {(otp === "sent" || otp === "verifying") && (
              <div className="mt-4 rounded-apple border border-brand-200 bg-brand-50 p-4">
                <label className="block text-apple-sm font-medium text-apple-text" htmlFor="booking-code">Enter the 6-digit code we texted to {phoneInput}</label>
                <input
                  id="booking-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  autoFocus
                  value={code}
                  disabled={otp === "verifying"}
                  onChange={(e) => {
                    const v = e.target.value.replace(/\D/g, "").slice(0, 6);
                    setCode(v);
                    if (v.length === 6) void verifyCode(v);
                  }}
                  className="input mt-2 h-14 text-center font-mono !text-2xl tracking-[0.5em]"
                />
                <p className="mt-2 text-apple-xs text-apple-text-secondary">{otp === "verifying" ? "Checking…" : "The code is good for a few minutes."}</p>
              </div>
            )}
            {otpError && <p className="mt-3 text-apple-sm text-apple-red">{otpError}</p>}
            <p className="mt-4 flex items-start gap-2 text-apple-xs text-apple-text-tertiary">
              <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0" />
              We only use your number to find your account and send reservation texts.
            </p>
          </Section>
        )}

        {/* ───────────── Who you are (steps 2+) ───────────── */}
        {identity && auth && stage !== "phone" && stage !== "done" && (
          <IdentityCard identity={identity} phone={auth.phone} onSwitch={() => signOut()} compact={stage !== "plan"} className="mt-5" />
        )}

        {/* ───────────── Step 2: time & bay ───────────── */}
        {stage === "plan" && identity && (
          <div className="mt-5 space-y-5">
            <Section title="Day" icon={<CalendarDays className="h-4 w-4" />}>
              <div className="-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1 sm:-mx-5 sm:px-5">
                {days.map((d) => {
                  const active = d === date;
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => { setDate(d); setCarryTime(null); }}
                      className={cx("flex w-[68px] shrink-0 flex-col items-center rounded-2xl border px-2 py-2.5 transition-colors", active ? "border-brand-600 bg-brand-600 text-white shadow-sm" : "border-apple-border bg-white text-apple-text hover:border-brand-300")}
                    >
                      <span className={cx("text-[11px] font-medium uppercase tracking-wide", active ? "text-white/80" : "text-apple-text-tertiary")}>{d === today ? "Today" : ymdLabel(d, { weekday: "short" })}</span>
                      <span className="mt-0.5 text-xl font-semibold leading-6">{ymdLabel(d, { day: "numeric" })}</span>
                      <span className={cx("text-[11px]", active ? "text-white/80" : "text-apple-text-secondary")}>{ymdLabel(d, { month: "short" })}</span>
                    </button>
                  );
                })}
              </div>
            </Section>

            <Section title="Who's playing" icon={<Users className="h-4 w-4" />}>
              <div className="mt-3 divide-y divide-apple-divider">
                <Counter
                  label="Additional members"
                  hint="You're already counted. Other members check in at the tee time."
                  value={additionalMembers}
                  max={maxAdditional}
                  onChange={(n) => setParty(n, guests)}
                />
                <Counter
                  label="Non-member guests"
                  hint={
                    guestCap === 0
                      ? isMember ? "Playing guests aren't available on this plan." : "Guests can't be added online for this club."
                      : isMember
                        ? `${included > 0 ? `${included} included with your plan. ` : ""}Extra guests ${money(extraFee)} each. Up to ${maxGuests}.`
                        : `${(pass?.guestTiersCents ?? []).slice(0, guestCap).map((c, i) => `${money(c)} ${ORDINALS[i] ?? `${i + 1}th`}${i === 0 ? " guest" : ""}`).join(" · ")}. Up to ${maxGuests}.`
                  }
                  value={guests}
                  max={maxGuests}
                  onChange={(n) => setParty(additionalMembers, n)}
                  badge={guests === 0 ? undefined : guestPrice > 0 ? `+${money(guestPrice)}` : isMember ? "included" : passCovers ? "on your pass" : undefined}
                />
              </div>
              <p className="mt-3 text-apple-xs text-apple-text-tertiary">
                A bay holds {capacity} people, including you. Spectators are free.
                {isMember ? ` A ${money(identity.guests.unauthorizedFeeCents)} charge applies for any playing guest who isn't on the reservation.` : ""}
              </p>
            </Section>

            <Section title="Which hand do you play?" subtitle={savedHand ? "From your profile." : "We'll save this to your profile and use it next time."}>
              <Segmented
                className="mt-3"
                value={hand}
                onChange={(v) => setHandChoice(v)}
                options={[{ value: "RH", label: "Right-handed" }, { value: "LH", label: "Left-handed" }]}
              />
            </Section>

            <Section title="Length" icon={<Clock className="h-4 w-4" />}>
              <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
                {durations.map((d) => (
                  <button key={d} type="button" onClick={() => setDuration(d)} className={cx("rounded-xl border py-2.5 text-apple-sm font-medium transition-colors", d === duration ? "border-brand-600 bg-brand-600 text-white" : "border-apple-border bg-white text-apple-text hover:border-brand-300")}>
                    {minutesLabel(d)}
                  </button>
                ))}
              </div>
            </Section>

            <Section title="Start time">
              <div className={cx("mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2.5", kind === "GROUP" ? "border-brand-200 bg-brand-50 text-brand-800" : "border-sky-200 bg-sky-50 text-sky-800")}>
                <span className="flex items-center gap-2 text-apple-sm font-medium">
                  <Users className="h-4 w-4" />
                  {kind === "GROUP" ? `Group bay · party of ${people}` : bayHand ? `Single bay · ${bayHand === "LH" ? "left" : "right"}-handed${people >= 2 ? ` · party of ${people}` : ""}` : "Single bay"}
                </span>
                {people >= 2 && (
                  <button
                    type="button"
                    className="text-apple-xs font-semibold underline underline-offset-2"
                    onClick={() => {
                      if (singleMode) setSingleMode(false);
                      else seeSingleBays(hand ?? "RH", null);
                    }}
                  >
                    {singleMode ? "Show group bay times" : "Show single bay times"}
                  </button>
                )}
                {solo && sameDay && clubHasGroupBays && (
                  <span className="rounded-full bg-brand-600 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-white">+ Group bays today</span>
                )}
              </div>

              {solo && clubHasGroupBays && (sameDay ? (
                <p className="mt-2 text-apple-xs text-apple-text-secondary">
                  <span className="font-semibold text-brand-800">{SAME_DAY_GROUP_BAY_NOTE}</span>{" "}
                  {anyGroupBayTimes
                    ? <>You get a single bay when one is free. Times marked <span className="font-semibold text-brand-800">Group bay</span> are in a group bay, because the single bays are taken then.</>
                    : "You get a single bay when one is free, and you can switch to a group bay once you pick a time."}
                </p>
              ) : bayHand !== "LH" ? (
                <p className="mt-2 text-apple-xs text-apple-text-tertiary">{GROUP_BAY_LATER_NOTE}</p>
              ) : null)}

              {kind === "SINGLE" && people >= 2 && (
                <div className="mt-3 rounded-xl border border-sky-200 bg-white p-3">
                  <p className="text-apple-sm text-apple-text">{SINGLE_BAY_NOTE} Everyone in your party needs to play the same way.</p>
                  <Segmented className="mt-2" value={partyHand} onChange={(v) => setPartyHand(v)} options={[{ value: "RH", label: "All right-handed" }, { value: "LH", label: "All left-handed" }]} />
                </div>
              )}

              {!timesReady ? (
                <Notice tone="info" className="mt-3">Tell us which hand you play to see single bay times.</Notice>
              ) : loadingTimes ? (
                <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-11 animate-pulse rounded-xl bg-apple-divider" />)}
                </div>
              ) : timesError ? (
                <Notice tone="error" className="mt-3">{timesError}</Notice>
              ) : grid.length === 0 ? (
                <Notice tone="info" className="mt-3">
                  {date === today ? "Nothing left today for that length. Try a shorter session or another day." : "That day is full for this length. Try another day or a shorter session."}
                </Notice>
              ) : (
                <>
                  {kind === "GROUP" && openTimes.length === 0 && (
                    <Notice tone="warn" className="mt-3">
                      {groupBaysFullMessage()}
                      <SingleBayButtons full={{ time: "", RH: fullTimes.some((f) => f.RH), LH: fullTimes.some((f) => f.LH) }} onPick={(h) => seeSingleBays(h, null)} />
                    </Notice>
                  )}
                  {DAY_PARTS.map((part) => ({ part, times: grid.filter((g) => g.time >= part.from && g.time < part.to) })).filter((g) => g.times.length > 0).map(({ part, times }) => (
                  <div key={part.label} className="mt-4 first:mt-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-apple-text-tertiary">{part.label}</p>
                  <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
                    {times.map(({ time: t, full, groupBay }) => {
                      const active = t === time;
                      if (full) {
                        const open = fullNotice?.time === t;
                        return (
                          <button key={t} type="button" onClick={() => { pickTime(null); setFullNoticeTime(open ? null : t); }} aria-label={`${hhmmLabel(t)}, no group bays available`}
                            className={cx("rounded-xl border border-dashed py-2 text-apple-sm transition-colors", open ? "border-amber-400 bg-amber-50 text-amber-800" : "border-apple-border bg-apple-fill-secondary text-apple-text-tertiary hover:border-amber-300")}>
                            <span className="block font-medium line-through decoration-1">{hhmmLabel(t)}</span>
                            <span className="block text-[10px] uppercase tracking-wide">Group bays full</span>
                          </button>
                        );
                      }
                      // Green is a group bay and blue a single bay, as in the banner above; the caption says so in words.
                      const green = kind === "GROUP" || groupBay;
                      return (
                        <button key={t} type="button" onClick={() => pickTime(t)} aria-pressed={active} aria-label={groupBay ? `${hhmmLabel(t)}, in a group bay` : undefined}
                          className={cx("rounded-xl border text-apple-sm font-semibold transition-colors", groupBay ? "py-2" : "py-3", green
                            ? active ? "border-brand-600 bg-brand-600 text-white" : "border-brand-200 bg-brand-50 text-brand-800 hover:border-brand-400"
                            : active ? "border-sky-600 bg-sky-600 text-white" : "border-sky-200 bg-sky-50 text-sky-800 hover:border-sky-400")}>
                          <span className="block">{hhmmLabel(t)}</span>
                          {groupBay && <span className={cx("block text-[10px] font-medium uppercase tracking-wide", active ? "text-white/85" : "text-brand-700")}>Group bay</span>}
                        </button>
                      );
                    })}
                  </div>
                  </div>
                  ))}
                  {fullNotice && (
                    <Notice tone="warn" className="mt-3">
                      {groupBaysFullMessage(hhmmLabel(fullNotice.time))}
                      <SingleBayButtons full={fullNotice} onPick={(h) => seeSingleBays(h, fullNotice.time)} />
                    </Notice>
                  )}
                </>
              )}
            </Section>

            {time && bay && (
              <Section title="Your bay" icon={<MapPin className="h-4 w-4" />}>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3">
                  <div>
                    <p className="text-apple-lg font-semibold text-apple-text">Bay {bay}</p>
                    <p className="text-apple-xs text-apple-text-secondary">{bayLabel(bay)}{pickedBay === bay ? " · your pick" : " · assigned to you"}</p>
                  </div>
                  {freeBays.length > 1 && (
                    <button type="button" className="btn-secondary bg-white !px-4 !py-2" onClick={() => setShowBays((s) => !s)}>
                      {showBays ? "Keep this bay" : "Choose a different bay"}
                    </button>
                  )}
                </div>
                {putInGroupBay && (
                  <p className="mt-2 text-apple-xs text-apple-text-secondary">
                    No {bayHand === "LH" ? "left" : "right"}-handed single bay is open at this time, so you have a group bay{solo && sameDay && bayHand !== "LH" ? ". Group bays are open to single players on the day" : ""}.
                  </p>
                )}
                {openGroupBay != null && !showBays && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-apple-border bg-white px-4 py-2.5">
                    <p className="text-apple-sm text-apple-text">
                      {solo && sameDay ? "Prefer a group bay? One is open at this time." : "A group bay is open at this time too."}
                    </p>
                    <button type="button" className="text-apple-sm font-semibold text-brand-700 underline underline-offset-2 hover:text-brand-800" onClick={() => pickBay(openGroupBay)}>
                      Switch to Bay {openGroupBay}
                    </button>
                  </div>
                )}
                {freeBays.length === 1 && <p className="mt-2 text-apple-xs text-apple-text-tertiary">This is the only bay open for your party at this time.</p>}
                {showBays && (
                  <div className="mt-3">
                    <p className="text-apple-xs text-apple-text-secondary">Open for {solo ? "you" : "your party"} at {hhmmLabel(time)}:</p>
                    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {freeBays.map((n) => (
                        <button key={n} type="button" onClick={() => pickBay(n)}
                          className={cx("rounded-xl border px-3 py-2.5 text-left transition-colors", n === bay ? "border-brand-600 bg-brand-600 text-white" : "border-apple-border bg-white hover:border-brand-300")}>
                          <span className="block text-apple-sm font-semibold">Bay {n}</span>
                          <span className={cx("block text-[11px]", n === bay ? "text-white/80" : "text-apple-text-secondary")}>{bayLabel(n)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </Section>
            )}

            {/* Sticky action bar */}
            <div className="fixed inset-x-0 bottom-0 z-20 border-t border-apple-border bg-white/95 px-4 py-3 backdrop-blur sm:static sm:rounded-2xl sm:border sm:shadow-apple">
              <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
                <div className="min-w-0">
                  {time ? (
                    <>
                      <p className="truncate text-apple-sm font-semibold text-apple-text">{summary}</p>
                      <p className="text-apple-xs text-apple-text-secondary">{minutesLabel(duration)} · party of {people}{guestPrice > 0 ? ` · guests ${money(guestPrice)}` : ""}</p>
                    </>
                  ) : (
                    <p className="text-apple-sm text-apple-text-secondary">{!hand ? "Tell us which hand you play." : "Pick a start time."}</p>
                  )}
                </div>
                <button type="button" onClick={goToReview} disabled={!canContinue} className="btn-primary shrink-0 !px-6 !py-3">
                  {working ? "One moment…" : "Continue"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ───────────── Step 3 (new guests): your info + checkout ───────────── */}
        {stage === "signup" && auth && window_ && (
          <div className="mt-5">
            {signup ? (
              <SignupClient
                {...signup}
                booking={{
                  phone: auth.phone,
                  phoneToken: auth.signupPhoneToken,
                  guests,
                  reservation: reservation(),
                  summary,
                  onChangeTime: () => setStage("plan"),
                  onComplete: (r) => void afterSignup(r),
                }}
              />
            ) : (
              <Section title="Almost there">
                <p className="mt-2 text-apple-sm text-apple-text-secondary">
                  Online sign-up isn&apos;t open for {location.name} yet, so we can&apos;t take a first reservation here.
                  {location.phone ? <> Call us at <a className="font-medium text-apple-blue" href={`tel:${location.phone}`}>{location.phone}</a> and we&apos;ll get you booked.</> : " Give the club a call and we'll get you booked."}
                </p>
                <button type="button" className="btn-secondary mt-4 bg-white" onClick={() => setStage("plan")}><ChevronLeft className="mr-1 h-4 w-4" />Back</button>
              </Section>
            )}
          </div>
        )}

        {/* ───────────── Step 3 (members and returning guests): confirm / checkout ───────────── */}
        {stage === "review" && quote && identity && time && (
          <div className="mt-5 space-y-5">
            <Section title="Your reservation">
              <dl className="mt-3 space-y-2 text-apple-sm">
                <Row k="Club" v={location.name} />
                <Row k="Day" v={ymdLabel(date, { weekday: "long", month: "long", day: "numeric" })} />
                <Row k="Time" v={`${hhmmLabel(time)} – ${endLabel} (${minutesLabel(duration)})`} />
                <Row k="Bay" v={`Bay ${quote.bayNumber} · ${bayLabel(quote.bayNumber)}`} />
                <Row k="Party" v={`${people} of ${capacity}${additionalMembers ? ` · ${additionalMembers} other member${additionalMembers === 1 ? "" : "s"}` : ""}${guests ? ` · ${guests} guest${guests === 1 ? "" : "s"}` : ""}`} />
              </dl>
              <button type="button" className="mt-3 text-apple-xs font-semibold text-apple-blue hover:underline" onClick={() => setStage("plan")}>Change</button>
            </Section>

            <Section title={quote.mode === "DAY_PASS" ? "Checkout" : "Cost"} icon={<CreditCard className="h-4 w-4" />}>
              <dl className="mt-3 space-y-2 text-apple-sm">
                {quote.lines.map((l, i) => <Row key={i} k={l.label} v={l.cents > 0 ? money(l.cents) : quote.mode === "COVERED" && i === 0 ? "Covered" : "Included"} />)}
                <div className="border-t border-apple-divider pt-2">
                  {quote.mode === "DAY_PASS"
                    ? <Row k="Due now" v={money(quote.dueNowCents)} strong />
                    : quote.dueAtStartCents > 0
                      ? <Row k="Billed at your start time" v={money(quote.dueAtStartCents)} strong />
                      : <Row k="Due" v="$0" strong />}
                </div>
              </dl>

              {quote.mode === "COVERED" && quote.dueAtStartCents > 0 && (
                <p className="mt-3 text-apple-xs text-apple-text-secondary">Guest fees go on your account when the reservation starts. Cancel before then and they&apos;re waived.</p>
              )}
              {quote.mode === "DAY_PASS" && (
                <p className="mt-3 text-apple-xs text-apple-text-secondary">Your day pass covers the day of your reservation. It is charged now, when you reserve.</p>
              )}

              {needsAck && (
                <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl border border-apple-border bg-apple-fill-secondary p-3">
                  <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 rounded border-apple-border accent-green-600" />
                  <span className="text-apple-sm text-apple-text">
                    {quote.mode === "DAY_PASS"
                      ? newCard || !quote.card
                        ? `I understand my card will be charged ${money(quote.dueNowCents)} when I reserve.`
                        : `I understand the card on my account${quote.card.last4 ? ` (${quote.card.brand ?? "card"} ending in ${quote.card.last4})` : ""} will be charged ${money(quote.dueNowCents)} when I reserve.`
                      : `I understand my account will be charged ${money(quote.dueAtStartCents)} for extra guests when my reservation starts.`}
                  </span>
                </label>
              )}

              {payError && <Notice tone="error" className="mt-4">{payError}</Notice>}

              {quote.mode === "DAY_PASS" && (newCard || !quote.card) ? (
                <div className={cx("mt-4", !ack && "pointer-events-none opacity-50")} aria-disabled={!ack}>
                  <p className="mb-2 text-apple-sm font-medium text-apple-text">{quote.card ? "Enter a new card" : "Card details"}</p>
                  <CardForm
                    square={square}
                    intent="CHARGE"
                    amountCents={quote.dueNowCents}
                    billingContact={{ givenName: identity.member?.firstName, phone: auth?.phone, countryCode: "US" }}
                    submitting={working}
                    disabled={!ack}
                    onToken={(card) => book({ sourceId: card.sourceId, verificationToken: card.verificationToken })}
                    buttonLabel={<>Pay {money(quote.dueNowCents)} &amp; reserve</>}
                  >
                    <p className="text-apple-xs text-apple-text-tertiary">We keep this card on your account for future visits.</p>
                  </CardForm>
                  {!ack && <p className="mt-2 text-apple-xs text-apple-text-secondary">Tick the box above to pay.</p>}
                  {quote.card && <button type="button" className="mt-3 text-apple-xs font-semibold text-apple-blue hover:underline" onClick={() => { setNewCard(false); setPayError(null); }}>Use the card on my account instead</button>}
                </div>
              ) : (
                <div className="mt-4">
                  {quote.mode === "DAY_PASS" && quote.card && (
                    <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-apple-border bg-white px-3 py-2.5 text-apple-sm">
                      <span className="flex items-center gap-2 text-apple-text"><CreditCard className="h-4 w-4 text-apple-text-secondary" />{quote.card.brand ?? "Card"} ending in {quote.card.last4 ?? "····"}</span>
                      <button type="button" className="text-apple-xs font-semibold text-apple-blue hover:underline" onClick={() => setNewCard(true)}>Use a different card</button>
                    </div>
                  )}
                  <button type="button" disabled={working || (needsAck && !ack)} onClick={() => void book().catch(() => {})} className="btn-primary w-full !py-3.5 !text-base">
                    {working ? "Reserving…" : quote.mode === "DAY_PASS" ? `Pay ${money(quote.dueNowCents)} & reserve` : "Confirm reservation"}
                  </button>
                </div>
              )}
              <button type="button" className="mt-3 flex items-center text-apple-xs font-medium text-apple-text-secondary hover:text-apple-text" onClick={() => setStage("plan")} disabled={working}>
                <ChevronLeft className="mr-0.5 h-3.5 w-3.5" />Back to times
              </button>
            </Section>
          </div>
        )}

        {(stage === "review" || stage === "signup") && !time && (
          <Section className="mt-5" title="That time is no longer open">
            <p className="mt-2 text-apple-sm text-apple-text-secondary">Pick another start time to carry on. Nothing has been charged.</p>
            <button type="button" className="btn-primary mt-4" onClick={() => backToTimes("Pick another start time.", "info")}>See open times</button>
          </Section>
        )}

        {/* ───────────── Done ───────────── */}
        {stage === "done" && confirmed && (
          <div className="mt-4">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-600 text-white shadow-apple-md"><Check className="h-7 w-7" /></div>
            <h1 className="mt-4 text-apple-3xl font-semibold tracking-tight text-apple-text">You&apos;re booked{confirmed.firstName ? `, ${confirmed.firstName}` : ""}.</h1>
            <p className="mt-1 text-apple-base text-apple-text-secondary">We&apos;ve sent your confirmation. See you at the club.</p>
            <Section className="mt-5">
              <dl className="space-y-2 text-apple-sm">
                <Row k="Club" v={confirmed.locationName || location.name} />
                <Row k="Bay" v={`Bay ${confirmed.bayNumber}`} strong />
                <Row k="Day" v={ymdLabel(ymdInTz(new Date(confirmed.start), tz), { weekday: "long", month: "long", day: "numeric" })} />
                <Row k="Time" v={`${hhmmLabel(hhmmInTz(new Date(confirmed.start), tz))} – ${hhmmLabel(hhmmInTz(new Date(confirmed.end), tz))}`} />
                {confirmed.guestCount > 0 && <Row k="Guests" v={String(confirmed.guestCount)} />}
                {(confirmed.chargedCents ?? 0) > 0 && <Row k="Charged today" v={money(confirmed.chargedCents!)} />}
                {confirmed.guestFeeCents > 0 && <Row k="Guest fee at start time" v={money(confirmed.guestFeeCents)} />}
              </dl>
              {location.address && <p className="mt-3 flex items-start gap-2 text-apple-xs text-apple-text-secondary"><MapPin className="mt-px h-3.5 w-3.5 shrink-0" />{location.address}</p>}
            </Section>
            <div className="mt-5 flex flex-col gap-2 sm:flex-row">
              <a href={confirmed.manageUrl} className="btn-secondary flex-1 bg-white !py-3">Manage or cancel</a>
              <button type="button" onClick={bookAnother} className="btn-primary flex-1 !py-3">Book another</button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

function Row({ k, v, strong }: { k: string; v: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-apple-text-secondary">{k}</dt>
      <dd className={cx("text-right text-apple-text", strong ? "text-apple-lg font-semibold" : "font-medium")}>{v}</dd>
    </div>
  );
}

function SingleBayButtons({ full, onPick }: { full: GroupFullTime; onPick: (hand: Hand) => void }) {
  return (
    <span className="mt-3 flex flex-wrap gap-2">
      <button type="button" disabled={!full.RH} onClick={() => onPick("RH")} className="rounded-full border border-amber-300 bg-white px-3 py-1.5 text-apple-xs font-semibold text-amber-900 disabled:opacity-40">
        Right-handed single bays{full.RH ? "" : " (full)"}
      </button>
      <button type="button" disabled={!full.LH} onClick={() => onPick("LH")} className="rounded-full border border-amber-300 bg-white px-3 py-1.5 text-apple-xs font-semibold text-amber-900 disabled:opacity-40">
        Left-handed single bay{full.LH ? "" : " (full)"}
      </button>
    </span>
  );
}

/** Member or guest, how many guests they can bring and what those cost. */
function IdentityCard({ identity, phone, onSwitch, compact = false, className }: { identity: WebBookingIdentity; phone: string; onSwitch: () => void; compact?: boolean; className?: string }) {
  const pass = identity.dayPass;
  const g = identity.guests;
  const tiers = (pass?.guestTiersCents ?? []).slice(0, pass?.maxGuests ?? 0).map((c, i) => `${money(c)} for the ${ORDINALS[i] ?? `${i + 1}th`}`).join(", ");
  const name = identity.member ? `${identity.member.firstName}${identity.member.lastInitial ? ` ${identity.member.lastInitial}.` : ""}` : null;
  const through = identity.pass ? new Date(identity.pass.validThrough).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null;
  const member = identity.kind === "MEMBER";
  return (
    <section className={cx("rounded-2xl border bg-white p-4 shadow-apple sm:p-5", member ? "border-brand-200" : "border-apple-border", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide", member ? "bg-brand-600 text-white" : "bg-slate-900 text-white")}>
            {member ? <><ShieldCheck className="h-3.5 w-3.5" />Member</> : identity.kind === "NEW" ? "New guest" : identity.dayPassHolder ? "Day pass guest" : "Guest"}
          </span>
          <p className="mt-2 text-apple-lg font-semibold text-apple-text">
            {member ? `Welcome back, ${name}` : name ? `Welcome back, ${name}` : "Welcome to Tee24"}
          </p>
          {member && identity.planName && <p className="text-apple-sm text-apple-text-secondary">{identity.planName}</p>}
        </div>
        <button type="button" onClick={onSwitch} className="shrink-0 text-apple-xs text-apple-text-secondary underline underline-offset-2 hover:text-apple-text">
          {formatPhone(phone.replace(/^\+1/, ""))} · not you?
        </button>
      </div>

      <ul className={cx("mt-3 space-y-1.5 text-apple-sm text-apple-text", compact && "hidden")}>
        {member ? (
          <>
            <Fact>{g.included > 0 ? `Your plan includes ${g.included} playing guest${g.included === 1 ? "" : "s"} per visit.` : "Your plan covers you. It doesn't include playing guests."}</Fact>
            <Fact>Extra guests are {money(g.extraFeeCents)} each, up to {g.maxExtra.SINGLE} more in a single bay or {g.maxExtra.GROUP} in a group bay. They go on your account at your start time.</Fact>
            <Fact>Other members can join you at no charge.</Fact>
          </>
        ) : (
          <>
            {identity.note && <Fact>{identity.note}</Fact>}
            {identity.pass && through && <Fact>Your day pass is paid and good through {through}. Reservations in that window are covered.</Fact>}
            {pass ? (
              <>
                <Fact>{identity.pass ? "After that, each" : "Each"} visit needs a day pass ({pass.name}): {money(pass.priceCents)} for you.</Fact>
                {pass.maxGuests > 0 && <Fact>Bring up to {pass.maxGuests} guest{pass.maxGuests === 1 ? "" : "s"}: {tiers}.</Fact>}
                {pass.surchargeBps > 0 && <Fact>A {(pass.surchargeBps / 100).toFixed(pass.surchargeBps % 100 ? 2 : 0)}% card surcharge applies at this club.</Fact>}
                <Fact>
                  {identity.kind === "NEW"
                    ? "Pick a time, add your details, then check out. Your card is charged when you reserve."
                    : identity.card
                      ? `Charged to your ${identity.card.brand ?? "card"} ending in ${identity.card.last4 ?? "····"} when you reserve.`
                      : "We don't have a card on your account yet, so you'll add one at checkout."}
                </Fact>
              </>
            ) : (
              <Fact>Day passes aren&apos;t sold online for this club yet. Give the club a call to reserve.</Fact>
            )}
          </>
        )}
      </ul>
    </section>
  );
}

function Fact({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-apple-text-tertiary" />
      <span>{children}</span>
    </li>
  );
}
