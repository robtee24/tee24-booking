/**
 * The evidence a bay kiosk sends with a too-many-players alert (kiosk 1.5.6+):
 * the screenshot of GSPro it counted the players in, and the rows of the player
 * list it counted.
 *
 * It comes from a bay PC over the internet, so nothing in it is trusted: every
 * number is bounded, every string cut, and the picture is kept only when it
 * really is a JPEG or a PNG of a sensible size.
 */

/** One counted row of GSPro's player list, in pixels of the screen it was read from. */
export type EvidenceRow = { text: string; x: number; y: number; w: number; h: number };

/** What is stored on the alert (`GuestViolation.evidence`). */
export type ViolationEvidence = {
  /** When the kiosk took the picture (ISO), null if it did not say */
  at: string | null;
  /** Size of the bay's screen in pixels; 0 when no picture was taken */
  w: number;
  h: number;
  /** Players the kiosk read in this very picture (null: the list was not readable in it) */
  playerCount: number | null;
  rows: EvidenceRow[];
  /** Why there is no picture, when the kiosk could not take or send one */
  error: string | null;
};

export type ViolationImage = { mimeType: "image/jpeg" | "image/png"; data: Buffer };

/** Largest picture kept, in bytes. The kiosk sends about 200 KB (a 1280 px wide JPEG). */
export const MAX_EVIDENCE_IMAGE_BYTES = 1_500_000;
const MAX_ROWS = 16;
const MAX_DIMENSION = 20_000;

const num = (v: unknown, max: number): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : 0;
};

// Control characters out, so the text is safe to show and to store.
const text = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, max) : "");

function isJpeg(b: Buffer): boolean {
  return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

function isPng(b: Buffer): boolean {
  return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
}

function parseImage(raw: unknown): { image: ViolationImage | null; problem: string | null } {
  if (!raw || typeof raw !== "object") return { image: null, problem: null };
  const base64 = (raw as { base64?: unknown }).base64;
  if (typeof base64 !== "string" || !base64) return { image: null, problem: null };
  // 4 base64 characters carry 3 bytes; refuse before decoding anything oversized.
  if (base64.length > Math.ceil((MAX_EVIDENCE_IMAGE_BYTES * 4) / 3) + 4) return { image: null, problem: "the screenshot was too large to keep" };
  const data = Buffer.from(base64, "base64");
  if (data.length === 0 || data.length > MAX_EVIDENCE_IMAGE_BYTES) return { image: null, problem: "the screenshot was too large to keep" };
  // The type is read from the picture itself, not from what the kiosk says it is.
  if (isJpeg(data)) return { image: { mimeType: "image/jpeg", data }, problem: null };
  if (isPng(data)) return { image: { mimeType: "image/png", data }, problem: null };
  return { image: null, problem: "the screenshot was not a picture" };
}

function normalize(r: Record<string, unknown>): ViolationEvidence {
  const rows: EvidenceRow[] = [];
  if (Array.isArray(r.rows)) {
    for (const item of r.rows.slice(0, MAX_ROWS)) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      rows.push({ text: text(row.text, 80), x: num(row.x, MAX_DIMENSION), y: num(row.y, MAX_DIMENSION), w: num(row.w, MAX_DIMENSION), h: num(row.h, MAX_DIMENSION) });
    }
  }
  const at = typeof r.at === "string" && !Number.isNaN(Date.parse(r.at)) ? new Date(r.at).toISOString() : null;
  const playerCount = r.playerCount == null ? null : num(r.playerCount, MAX_ROWS);
  return { at, w: num(r.w, MAX_DIMENSION), h: num(r.h, MAX_DIMENSION), playerCount, rows, error: text(r.error, 200) || null };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Check what a kiosk sent. Null when it sent nothing usable (kiosks up to 1.5.5
 * send no evidence at all).
 */
export function parseViolationEvidence(raw: unknown): { evidence: ViolationEvidence; image: ViolationImage | null } | null {
  if (!isRecord(raw)) return null;
  const { image, problem } = parseImage(raw.image);
  const read = normalize(raw);
  // With a picture there is nothing to explain; without one, say why (ours first: it is the later reason).
  const evidence: ViolationEvidence = { ...read, error: image ? null : problem ?? read.error };
  // Nothing worth keeping: no picture, no rows, no reason.
  if (!image && evidence.rows.length === 0 && !evidence.error) return null;
  return { evidence, image };
}

/** Read `GuestViolation.evidence` back out of the database (it is JSON, so it is checked again). */
export function storedViolationEvidence(json: unknown): ViolationEvidence | null {
  return isRecord(json) ? normalize(json) : null;
}

/**
 * Where a counted row sits on the picture, as percentages of it, so the admin
 * page can outline it at any size. Null when the screen size is unknown.
 */
export function rowBox(row: EvidenceRow, w: number, h: number): { left: number; top: number; width: number; height: number } | null {
  if (!(w > 0) || !(h > 0)) return null;
  const pct = (v: number, of: number) => Math.max(0, Math.min(100, (v / of) * 100));
  const left = pct(row.x, w);
  const top = pct(row.y, h);
  return { left, top, width: Math.min(100 - left, pct(row.w, w)), height: Math.min(100 - top, pct(row.h, h)) };
}
