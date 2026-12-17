/**
 * Square integration — payments, customers, cards on file, subscriptions, refunds.
 *
 * Outbound calls go through Square REST API via `fetch` (no npm SDK). We use
 * idempotency keys derived from our domain entity IDs + attempt numbers so
 * retries are safe.
 *
 * Inbound webhooks land in `app/api/webhooks/square/route.ts`.
 *
 * Credentials are PER LOCATION: each Tee24 location can be connected to its own
 * Square business (Admin → Billing → Settings → Square). Secrets live encrypted
 * on the Location row (lib/secrets.ts). The SQUARE_* env vars remain a fallback
 * that applies to any location without its own connection:
 *  - SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID, NEXT_PUBLIC_SQUARE_APPLICATION_ID
 *  - SQUARE_ENV ("production" | "sandbox"), SQUARE_WEBHOOK_SIGNATURE_KEY,
 *    SQUARE_WEBHOOK_NOTIFICATION_URL
 *
 * Every API helper takes the resolved `SquareCreds` as its first argument;
 * resolve them with `getSquareCreds(locationId)` / `requireSquare(locationId)`.
 * When a location has no credentials, callers fall back to manual (cash/other)
 * collection.
 */
import crypto from "crypto";
import { getPrisma } from "@/lib/db";
import { decryptSecret, secretHint } from "@/lib/secrets";

const ENVS = {
  production: "https://connect.squareup.com",
  sandbox: "https://connect.squareupsandbox.com",
} as const;

export type SquareEnv = keyof typeof ENVS;

export type SquareCreds = {
  /** Server-to-server access token (never sent to the browser). */
  accessToken: string;
  /** Web Payments SDK application id (browser card entry). */
  applicationId: string | null;
  /** Square's location id inside that account. */
  locationId: string;
  env: SquareEnv;
  webhookSignatureKey: string | null;
  source: "location" | "env";
  /**
   * Square's id for the business these credentials belong to. Cards on file and
   * customers live in an account, so this decides which cards the credentials can
   * charge. Null when not known yet (env fallback, or a connection saved before it
   * was recorded — `listSquareAccounts()` fills it in).
   */
  merchantId: string | null;
};

export function normalizeSquareEnv(v: string | null | undefined): SquareEnv {
  return (v || "").toLowerCase() === "sandbox" ? "sandbox" : "production";
}

/** Env-derived credentials (legacy single-account setup). `null` when unset. */
export function envSquareCreds(): SquareCreds | null {
  const accessToken = process.env.SQUARE_ACCESS_TOKEN;
  const locationId = process.env.SQUARE_LOCATION_ID;
  if (!accessToken || !locationId) return null;
  return {
    accessToken,
    applicationId: process.env.NEXT_PUBLIC_SQUARE_APPLICATION_ID ?? null,
    locationId,
    env: normalizeSquareEnv(process.env.SQUARE_ENV ?? "sandbox"),
    webhookSignatureKey: process.env.SQUARE_WEBHOOK_SIGNATURE_KEY ?? null,
    source: "env",
    merchantId: null,
  };
}

const LOCATION_SQUARE_SELECT = {
  squareEnv: true,
  squareApplicationId: true,
  squareLocationId: true,
  squareAccessTokenEnc: true,
  squareWebhookSignatureKeyEnc: true,
  squareMerchantName: true,
  squareMerchantId: true,
  squareConnectedAt: true,
} as const;

type LocationSquareRow = {
  squareEnv: string | null;
  squareApplicationId: string | null;
  squareLocationId: string | null;
  squareAccessTokenEnc: string | null;
  squareWebhookSignatureKeyEnc: string | null;
  squareMerchantName?: string | null;
  squareMerchantId?: string | null;
  squareConnectedAt?: Date | null;
};

export function credsFromLocationRow(row: LocationSquareRow | null | undefined): SquareCreds | null {
  if (!row?.squareAccessTokenEnc || !row.squareLocationId) return null;
  const accessToken = decryptSecret(row.squareAccessTokenEnc);
  if (!accessToken) return null;
  return {
    accessToken,
    applicationId: row.squareApplicationId ?? null,
    locationId: row.squareLocationId,
    env: normalizeSquareEnv(row.squareEnv),
    webhookSignatureKey: decryptSecret(row.squareWebhookSignatureKeyEnc) ?? null,
    source: "location",
    merchantId: row.squareMerchantId ?? null,
  };
}

// Short-lived cache so a cron pass over hundreds of invoices doesn't re-read
// (and re-decrypt) the same Location row every time.
const CACHE_TTL_MS = 30_000;
const credsCache = new Map<string, { at: number; creds: SquareCreds | null }>();

export function invalidateSquareCreds(locationId?: string) {
  if (locationId) credsCache.delete(locationId);
  else credsCache.clear();
  accountsCache = null;
}

/** Credentials for a Tee24 location: its own Square connection, else the env fallback. */
export async function getSquareCreds(locationId: string): Promise<SquareCreds | null> {
  const hit = credsCache.get(locationId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.creds;
  const row = await getPrisma().location.findUnique({ where: { id: locationId }, select: LOCATION_SQUARE_SELECT });
  let creds: SquareCreds | null = null;
  try {
    creds = credsFromLocationRow(row);
  } catch (e) {
    console.error(`[square] could not decrypt credentials for location ${locationId}`, e);
  }
  if (!creds) creds = envSquareCreds();
  credsCache.set(locationId, { at: Date.now(), creds });
  return creds;
}

/** Like `getSquareCreds` but throws a user-facing error when Square isn't connected. */
export async function requireSquare(locationId: string, message = "Square is not connected for this location"): Promise<SquareCreds> {
  const creds = await getSquareCreds(locationId);
  if (!creds) throw new Error(message);
  return creds;
}

/** True when the server can charge cards on file for this location. */
export async function isSquareConfigured(locationId: string): Promise<boolean> {
  return Boolean(await getSquareCreds(locationId));
}

// ---------------------------------------------------------------------------
// Accounts — which Square business holds a card
// ---------------------------------------------------------------------------
//
// A card on file belongs to one Square account (merchant) and can only be charged
// through it. That is normally the member's own location's account, but not for
// members who joined at the other location, moved, or were merged across
// locations. Every connected location's account is therefore a candidate, and the
// card's own account always wins over the invoice's location.

/** One connected Square account, reached through the location it is connected to. */
export type SquareAccount = {
  /** The Tee24 location whose Square connection this is. */
  locationId: string;
  slug: string;
  name: string;
  merchantId: string | null;
  merchantName: string | null;
  creds: SquareCreds;
};

let accountsCache: { at: number; accounts: SquareAccount[] } | null = null;

/**
 * Every location that has its own Square connection. Connections saved before the
 * account id was recorded are completed here (one call to Square, then stored).
 */
export async function listSquareAccounts(): Promise<SquareAccount[]> {
  if (accountsCache && Date.now() - accountsCache.at < CACHE_TTL_MS) return accountsCache.accounts;
  const prisma = getPrisma();
  const rows = await prisma.location.findMany({
    where: { squareAccessTokenEnc: { not: null } },
    select: { id: true, slug: true, name: true, ...LOCATION_SQUARE_SELECT },
    orderBy: { slug: "asc" },
  });
  const accounts: SquareAccount[] = [];
  for (const row of rows) {
    let creds: SquareCreds | null = null;
    try {
      creds = credsFromLocationRow(row);
    } catch (e) {
      console.error(`[square] could not decrypt credentials for location ${row.id}`, e);
    }
    if (!creds) continue;
    if (!creds.merchantId) {
      try {
        const locations = await squareListLocations(creds);
        const merchantId = (locations.find((l) => l.id === creds!.locationId) ?? locations[0])?.merchantId ?? null;
        if (merchantId) {
          await prisma.location.update({ where: { id: row.id }, data: { squareMerchantId: merchantId } });
          creds = { ...creds, merchantId };
          credsCache.delete(row.id);
        }
      } catch (e) {
        console.warn(`[square] could not read the account id for location ${row.id}`, e);
      }
    }
    accounts.push({ locationId: row.id, slug: row.slug, name: row.name, merchantId: creds.merchantId, merchantName: row.squareMerchantName ?? null, creds });
  }
  accountsCache = { at: Date.now(), accounts };
  return accounts;
}

export type CardAccountRoute =
  | { ok: true; creds: SquareCreds; /** True when the card is charged through another location's account. */ viaOtherAccount: boolean }
  | { ok: false; reason: string };

export const SQUARE_NOT_CONNECTED = "Square is not connected for this location";
export const SQUARE_CARD_ACCOUNT_GONE = "This card is stored in a Square account that is no longer connected — ask the member to add the card again";

/**
 * Which credentials can charge a card. Pure: the caller supplies the home
 * location's credentials and the connected accounts.
 *
 *  - Account unknown (card saved before it was recorded) → the home location, as before.
 *  - Card is in the home location's account → the home location.
 *  - Card is in another connected account → that account (the backup).
 *  - Card's account is not connected any more → refuse, rather than fail at Square
 *    and mark a good card as declined.
 */
export function routeCardToAccount(input: {
  homeLocationId: string;
  home: SquareCreds | null;
  cardMerchantId: string | null | undefined;
  accounts: Pick<SquareAccount, "locationId" | "merchantId" | "creds">[];
}): CardAccountRoute {
  const { home, cardMerchantId } = input;
  if (!cardMerchantId) return home ? { ok: true, creds: home, viaOtherAccount: false } : { ok: false, reason: SQUARE_NOT_CONNECTED };
  const homeMerchantId = home?.merchantId ?? input.accounts.find((a) => a.locationId === input.homeLocationId)?.merchantId ?? null;
  if (home && homeMerchantId === cardMerchantId) return { ok: true, creds: home, viaOtherAccount: false };
  const other = input.accounts.find((a) => a.merchantId === cardMerchantId);
  if (other) return { ok: true, creds: other.creds, viaOtherAccount: other.locationId !== input.homeLocationId };
  // We can't tell which account the home credentials are (env fallback): behave as before.
  if (home && !homeMerchantId) return { ok: true, creds: home, viaOtherAccount: false };
  return { ok: false, reason: home ? SQUARE_CARD_ACCOUNT_GONE : SQUARE_NOT_CONNECTED };
}

/** Credentials that can charge (or refund, or disable) something held in `merchantId`'s account. */
export async function getSquareCredsForAccount(homeLocationId: string, merchantId: string | null | undefined): Promise<CardAccountRoute> {
  const home = await getSquareCreds(homeLocationId);
  // The common case needs no extra lookups.
  if (!merchantId || (home?.merchantId && home.merchantId === merchantId)) return routeCardToAccount({ homeLocationId, home, cardMerchantId: merchantId, accounts: [] });
  return routeCardToAccount({ homeLocationId, home, cardMerchantId: merchantId, accounts: await listSquareAccounts() });
}

/**
 * Find which connected account holds a card whose account was never recorded:
 * the home location's account first, then every other one. Returns null when no
 * connected account has it.
 */
export async function locateSquareCard(cardId: string, homeLocationId: string): Promise<{ account: SquareAccount; card: SquareCard } | null> {
  const accounts = await listSquareAccounts();
  const ordered = [...accounts.filter((a) => a.locationId === homeLocationId), ...accounts.filter((a) => a.locationId !== homeLocationId)];
  const tried = new Set<string>();
  for (const account of ordered) {
    const key = account.merchantId ?? account.locationId;
    if (tried.has(key)) continue;
    tried.add(key);
    try {
      const card = await squareGetCard(account.creds, cardId);
      return { account, card };
    } catch (e) {
      if (e instanceof SquareApiError && (e.status === 404 || e.status === 403)) continue;
      throw e;
    }
  }
  return null;
}

/** True when the browser card form can also be rendered (needs the application id). */
export function squareSupportsCardEntry(creds: SquareCreds | null): boolean {
  return Boolean(creds?.applicationId);
}

/** Browser-safe config to pass to `<CardForm />`. Never includes the access token. */
export type SquarePublicConfig = {
  configured: boolean;
  applicationId: string | null;
  locationId: string | null;
  env: SquareEnv;
  sdkUrl: string;
};

export function getSquareWebSdkUrl(env: SquareEnv): string {
  return env === "production"
    ? "https://web.squarecdn.com/v1/square.js"
    : "https://sandbox.web.squarecdn.com/v1/square.js";
}

export function publicConfigFromCreds(creds: SquareCreds | null): SquarePublicConfig {
  const env = creds?.env ?? "production";
  return {
    configured: Boolean(creds && creds.applicationId),
    applicationId: creds?.applicationId ?? null,
    locationId: creds?.locationId ?? null,
    env,
    sdkUrl: getSquareWebSdkUrl(env),
  };
}

export async function getSquarePublicConfig(locationId: string): Promise<SquarePublicConfig> {
  return publicConfigFromCreds(await getSquareCreds(locationId));
}

// ---------------------------------------------------------------------------
// Admin status (never includes secrets)
// ---------------------------------------------------------------------------

export type SquareConnectionStatus = {
  configured: boolean;
  /** "location" = connected in the admin UI; "env" = SQUARE_* fallback; null = nothing. */
  source: "location" | "env" | null;
  env: SquareEnv;
  applicationId: string | null;
  squareLocationId: string | null;
  accessTokenHint: string | null;
  webhookSignatureKeySet: boolean;
  merchantName: string | null;
  connectedAt: string | null;
  /** Human-readable list of what's still missing for full functionality. */
  missing: string[];
  webhookUrl: string;
};

export async function getSquareConnectionStatus(locationId: string, appBaseUrl: string): Promise<SquareConnectionStatus> {
  const row = await getPrisma().location.findUnique({ where: { id: locationId }, select: LOCATION_SQUARE_SELECT });
  let own: SquareCreds | null = null;
  try {
    own = credsFromLocationRow(row);
  } catch {
    own = null;
  }
  const creds = own ?? envSquareCreds();
  const missing: string[] = [];
  if (!creds) missing.push("Access token", "Square location");
  else if (!creds.applicationId) missing.push("Application ID (needed for card entry in signup, portal and POS)");
  if (creds && !creds.webhookSignatureKey) missing.push("Webhook signature key (needed for refund / dispute / card-expiry sync)");
  return {
    configured: Boolean(creds),
    source: creds?.source ?? null,
    env: creds?.env ?? normalizeSquareEnv(row?.squareEnv),
    applicationId: creds?.applicationId ?? null,
    squareLocationId: creds?.locationId ?? null,
    accessTokenHint: creds ? secretHint(creds.accessToken) : null,
    webhookSignatureKeySet: Boolean(creds?.webhookSignatureKey),
    merchantName: own ? (row?.squareMerchantName ?? null) : null,
    connectedAt: own ? (row?.squareConnectedAt?.toISOString() ?? null) : null,
    missing,
    webhookUrl: `${appBaseUrl.replace(/\/$/, "")}/api/webhooks/square`,
  };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export class SquareApiError extends Error {
  status: number;
  code: string | null;
  detail: string | null;
  constructor(path: string, status: number, bodyText: string) {
    let code: string | null = null;
    let detail: string | null = null;
    try {
      const parsed = JSON.parse(bodyText);
      const first = parsed?.errors?.[0];
      code = first?.code ?? null;
      detail = first?.detail ?? null;
    } catch {
      /* non-JSON body */
    }
    super(`[square] ${path} failed (${status})${code ? ` ${code}` : ""}${detail ? `: ${detail}` : ""}`);
    this.name = "SquareApiError";
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/** Human-readable decline reason from a Square error (used for `lastFailureReason`). */
export function squareFailureReason(err: unknown): string {
  if (err instanceof SquareApiError) return err.code ? `${err.code}${err.detail ? ` — ${err.detail}` : ""}` : err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function squareFetch<T = any>(creds: SquareCreds, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${ENVS[creds.env]}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${creds.accessToken}`,
      "Content-Type": "application/json",
      "Square-Version": "2024-12-18",
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new SquareApiError(path, res.status, text);
  }
  return res.json();
}

// ---------- Account / locations (connection test + picker) ----------
export type SquareLocationInfo = { id: string; name: string; businessName: string | null; status: string; currency: string | null; merchantId: string | null };

/** List the locations visible to an access token. Used to validate a token and pick the Square location. */
export async function squareListLocations(creds: Pick<SquareCreds, "accessToken" | "env">): Promise<SquareLocationInfo[]> {
  const data = await squareFetch({ ...creds, applicationId: null, locationId: "", webhookSignatureKey: null, source: "location", merchantId: null }, "/v2/locations");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((data.locations ?? []) as any[]).map((l) => ({
    id: l.id,
    name: l.name ?? l.id,
    businessName: l.business_name ?? null,
    status: l.status ?? "ACTIVE",
    currency: l.currency ?? null,
    merchantId: l.merchant_id ?? null,
  }));
}

// ---------- Customers ----------
export async function squareCreateCustomer(creds: SquareCreds, input: {
  emailAddress: string;
  givenName: string;
  familyName: string;
  phoneNumber?: string;
  referenceId?: string;
}): Promise<{ id: string }> {
  const data = await squareFetch<{ customer: { id: string } }>(creds, "/v2/customers", {
    method: "POST",
    body: JSON.stringify({
      idempotency_key: input.referenceId ? `cust_${input.referenceId}` : crypto.randomUUID(),
      email_address: input.emailAddress,
      given_name: input.givenName,
      family_name: input.familyName,
      phone_number: input.phoneNumber,
      reference_id: input.referenceId,
    }),
  });
  return { id: data.customer.id };
}

// ---------- Cards on file ----------
export type SquareCard = {
  id: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  enabled: boolean;
  /** The customer that owns the card, and the account (merchant) that holds it. */
  customerId?: string | null;
  merchantId?: string | null;
  cardholderName?: string | null;
  /** Same physical card → same fingerprint, within one account. */
  fingerprint?: string | null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapCard(c: any): SquareCard {
  return {
    id: c.id,
    brand: c.card_brand ?? "CARD",
    last4: c.last_4 ?? "",
    expMonth: Number(c.exp_month ?? 0),
    expYear: Number(c.exp_year ?? 0),
    enabled: c.enabled !== false,
    customerId: c.customer_id ?? null,
    merchantId: c.merchant_id ?? null,
    cardholderName: c.cardholder_name ?? null,
    fingerprint: c.fingerprint ?? null,
  };
}

export async function squareCreateCardOnFile(creds: SquareCreds, input: {
  customerId: string;
  sourceId: string; // payment token from Web Payments SDK
  idempotencyKey: string;
  verificationToken?: string | null;
  cardholderName?: string | null;
  referenceId?: string | null;
}): Promise<SquareCard> {
  const data = await squareFetch(creds, "/v2/cards", {
    method: "POST",
    body: JSON.stringify({
      idempotency_key: input.idempotencyKey,
      source_id: input.sourceId,
      verification_token: input.verificationToken ?? undefined,
      card: {
        customer_id: input.customerId,
        cardholder_name: input.cardholderName ?? undefined,
        reference_id: input.referenceId ?? undefined,
      },
    }),
  });
  return mapCard(data.card);
}

export async function squareListCards(creds: SquareCreds, customerId: string): Promise<SquareCard[]> {
  const data = await squareFetch(creds, `/v2/cards?customer_id=${encodeURIComponent(customerId)}&include_disabled=false`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return ((data.cards ?? []) as any[]).map(mapCard);
}

export async function squareGetCard(creds: SquareCreds, cardId: string): Promise<SquareCard> {
  const data = await squareFetch(creds, `/v2/cards/${encodeURIComponent(cardId)}`);
  return mapCard(data.card);
}

export async function squareDisableCard(creds: SquareCreds, cardId: string): Promise<void> {
  await squareFetch(creds, `/v2/cards/${encodeURIComponent(cardId)}/disable`, { method: "POST" });
}

// ---------- Whole-account listings (linking cards that already exist in Square) ----------
export type SquareCustomerRecord = {
  id: string;
  email: string | null;
  phone: string | null;
  givenName: string | null;
  familyName: string | null;
  referenceId: string | null;
};

/** Follow Square's cursor to the end of a list, waiting out rate limits. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function squareListAll(creds: SquareCreds, path: string, key: string): Promise<any[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: any[] = [];
  let cursor: string | undefined;
  let waits = 0;
  for (let page = 0; page < 2000; page++) {
    const url = cursor ? `${path}${path.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}` : path;
    let data;
    try {
      data = await squareFetch(creds, url);
    } catch (e) {
      if (e instanceof SquareApiError && e.status === 429 && waits < 20) {
        waits++;
        await new Promise((r) => setTimeout(r, 1500));
        page--;
        continue;
      }
      throw e;
    }
    out.push(...(data[key] ?? []));
    cursor = data.cursor;
    if (!cursor) break;
  }
  return out;
}

/** Every enabled card on file in the account. */
export async function squareListAllCards(creds: SquareCreds): Promise<SquareCard[]> {
  return (await squareListAll(creds, "/v2/cards?include_disabled=false", "cards")).map(mapCard);
}

/** Every customer in the account. */
export async function squareListAllCustomers(creds: SquareCreds): Promise<SquareCustomerRecord[]> {
  return (await squareListAll(creds, "/v2/customers?limit=100", "customers")).map((c) => ({
    id: c.id,
    email: c.email_address ?? null,
    phone: c.phone_number ?? null,
    givenName: c.given_name ?? null,
    familyName: c.family_name ?? null,
    referenceId: c.reference_id ?? null,
  }));
}

// ---------- Charges (Payments) ----------
export type SquarePaymentResult = {
  id: string;
  status: string;
  receiptUrl?: string | null;
  cardBrand?: string | null;
  last4?: string | null;
};

export async function squareCreatePayment(creds: SquareCreds, input: {
  amountCents: number;
  currency?: string;
  sourceId: string; // card_id or web payment token
  customerId?: string;
  idempotencyKey: string;
  note?: string;
  referenceId?: string;
  verificationToken?: string | null;
  buyerEmailAddress?: string | null;
}): Promise<SquarePaymentResult> {
  const data = await squareFetch(creds, "/v2/payments", {
    method: "POST",
    body: JSON.stringify({
      source_id: input.sourceId,
      idempotency_key: input.idempotencyKey,
      amount_money: { amount: input.amountCents, currency: input.currency ?? "USD" },
      customer_id: input.customerId,
      location_id: creds.locationId,
      note: input.note,
      reference_id: input.referenceId,
      verification_token: input.verificationToken ?? undefined,
      buyer_email_address: input.buyerEmailAddress ?? undefined,
      autocomplete: true,
    }),
  });
  const p = data.payment;
  return {
    id: p.id,
    status: p.status,
    receiptUrl: p.receipt_url ?? null,
    cardBrand: p.card_details?.card?.card_brand ?? null,
    last4: p.card_details?.card?.last_4 ?? null,
  };
}

/**
 * Payments Square holds that carry our reference (the invoice id) and were taken in a time window.
 * Used to find out what became of a charge attempt we never got an answer for.
 */
export async function squareFindPaymentsByReference(creds: SquareCreds, input: { referenceId: string; from: Date; to: Date }): Promise<Array<SquarePaymentResult & { amountCents: number }>> {
  const out: Array<SquarePaymentResult & { amountCents: number }> = [];
  let cursor: string | undefined;
  do {
    const qs = new URLSearchParams({ begin_time: input.from.toISOString(), end_time: input.to.toISOString(), limit: "100" });
    if (creds.locationId) qs.set("location_id", creds.locationId);
    if (cursor) qs.set("cursor", cursor);
    const data = await squareFetch(creds, `/v2/payments?${qs.toString()}`);
    for (const p of data.payments ?? []) {
      if (p.reference_id !== input.referenceId) continue;
      out.push({
        id: p.id,
        status: p.status,
        receiptUrl: p.receipt_url ?? null,
        cardBrand: p.card_details?.card?.card_brand ?? null,
        last4: p.card_details?.card?.last_4 ?? null,
        amountCents: Number(p.amount_money?.amount ?? 0),
      });
    }
    cursor = data.cursor || undefined;
  } while (cursor);
  return out;
}

/**
 * Completed-or-not payments of one exact amount taken at one Square location in a
 * time window, with who paid and how much has been refunded. Used to find the
 * Square payment behind a payment GymDesk took (lib/gymdesk-payment-match).
 * Square lists one location per call; with no `locationId` that is the account's main one.
 */
export async function squareListPaymentsOfAmount(
  creds: SquareCreds,
  input: { from: Date; to: Date; amountCents: number; locationId?: string | null },
): Promise<Array<{ id: string; status: string; amountCents: number; refundedCents: number; createdAt: string; customerId: string | null; locationId: string | null }>> {
  const out: Array<{ id: string; status: string; amountCents: number; refundedCents: number; createdAt: string; customerId: string | null; locationId: string | null }> = [];
  let cursor: string | undefined;
  do {
    const qs = new URLSearchParams({ begin_time: input.from.toISOString(), end_time: input.to.toISOString(), total: String(input.amountCents), limit: "100" });
    if (input.locationId) qs.set("location_id", input.locationId);
    if (cursor) qs.set("cursor", cursor);
    const data = await squareFetch(creds, `/v2/payments?${qs.toString()}`);
    for (const p of data.payments ?? []) {
      out.push({
        id: p.id,
        status: String(p.status ?? ""),
        amountCents: Number(p.amount_money?.amount ?? 0),
        refundedCents: Number(p.refunded_money?.amount ?? 0),
        createdAt: String(p.created_at ?? ""),
        customerId: p.customer_id ?? null,
        locationId: p.location_id ?? null,
      });
    }
    cursor = data.cursor || undefined;
  } while (cursor);
  return out;
}

export async function squareGetPayment(creds: SquareCreds, paymentId: string): Promise<SquarePaymentResult & { amountCents: number }> {
  const data = await squareFetch(creds, `/v2/payments/${encodeURIComponent(paymentId)}`);
  const p = data.payment;
  return {
    id: p.id,
    status: p.status,
    receiptUrl: p.receipt_url ?? null,
    cardBrand: p.card_details?.card?.card_brand ?? null,
    last4: p.card_details?.card?.last_4 ?? null,
    amountCents: Number(p.amount_money?.amount ?? 0),
  };
}

// ---------- Refunds ----------
export async function squareCreateRefund(creds: SquareCreds, input: {
  paymentId: string;
  amountCents: number;
  currency?: string;
  idempotencyKey: string;
  reason?: string;
}): Promise<{ id: string; status: string }> {
  const data = await squareFetch(creds, "/v2/refunds", {
    method: "POST",
    body: JSON.stringify({
      idempotency_key: input.idempotencyKey,
      payment_id: input.paymentId,
      amount_money: { amount: input.amountCents, currency: input.currency ?? "USD" },
      reason: input.reason,
    }),
  });
  return { id: data.refund.id, status: data.refund.status };
}

/** Where a refund stands in Square: PENDING, COMPLETED, REJECTED or FAILED. Read only. */
export async function squareGetRefund(creds: SquareCreds, refundId: string): Promise<{ id: string; status: string; amountCents: number }> {
  const data = await squareFetch(creds, `/v2/refunds/${encodeURIComponent(refundId)}`);
  return { id: data.refund.id, status: String(data.refund.status ?? "PENDING"), amountCents: Number(data.refund.amount_money?.amount ?? 0) };
}

// ---------- Subscriptions ----------
export async function squareCreateSubscription(creds: SquareCreds, input: {
  customerId: string;
  planVariationId: string;
  cardId?: string;
  startDate?: string; // YYYY-MM-DD
  idempotencyKey: string;
}): Promise<{ id: string; status: string }> {
  const data = await squareFetch(creds, "/v2/subscriptions", {
    method: "POST",
    body: JSON.stringify({
      idempotency_key: input.idempotencyKey,
      location_id: creds.locationId,
      customer_id: input.customerId,
      plan_variation_id: input.planVariationId,
      start_date: input.startDate,
      card_id: input.cardId,
    }),
  });
  return { id: data.subscription.id, status: data.subscription.status };
}

export async function squareCancelSubscription(creds: SquareCreds, subscriptionId: string): Promise<void> {
  await squareFetch(creds, `/v2/subscriptions/${subscriptionId}/cancel`, { method: "POST" });
}

// ---------- Webhook verification ----------
/**
 * Verify a Square webhook signature against one signing key.
 * https://developer.squareup.com/docs/webhooks/step3validate
 */
export function verifySquareSignature(input: { body: string; signature: string; notificationUrl: string; signatureKey: string }): boolean {
  const hmac = crypto.createHmac("sha256", input.signatureKey);
  hmac.update(input.notificationUrl + input.body);
  const expected = hmac.digest("base64");
  if (expected.length !== input.signature.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(input.signature));
}

/**
 * With one Square account per location there is one webhook subscription (and
 * signing key) per account, all pointing at the same URL. Try every configured
 * key; return which location's account the event belongs to.
 */
export async function verifySquareWebhook(input: { body: string; signature: string; notificationUrl: string }): Promise<
  { ok: true; locationId: string | null; source: "location" | "env" } | { ok: false; reason: "no-keys" | "invalid" }
> {
  const rows = await getPrisma().location.findMany({
    where: { squareWebhookSignatureKeyEnc: { not: null } },
    select: { id: true, squareWebhookSignatureKeyEnc: true },
  });
  let anyKey = false;
  for (const row of rows) {
    let key: string | null = null;
    try {
      key = decryptSecret(row.squareWebhookSignatureKeyEnc);
    } catch {
      continue;
    }
    if (!key) continue;
    anyKey = true;
    if (verifySquareSignature({ ...input, signatureKey: key })) return { ok: true, locationId: row.id, source: "location" };
  }
  const envKey = process.env.SQUARE_WEBHOOK_SIGNATURE_KEY;
  if (envKey) {
    anyKey = true;
    if (verifySquareSignature({ ...input, signatureKey: envKey })) return { ok: true, locationId: null, source: "env" };
  }
  return { ok: false, reason: anyKey ? "invalid" : "no-keys" };
}
