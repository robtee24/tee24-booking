/**
 * Reading the player count off GSPro's screen, and deciding when it can be trusted.
 *
 * No Electron and no I/O in this file, so it is unit-tested from the web app's
 * test run (lib/kiosk-player-count.test.ts). screen.ts feeds it OCR lines.
 *
 * What counts as a player
 * -----------------------
 * Only the player list GSPro draws in the top-left corner during a round: one
 * row per player, each ending in that player's distance ("152 yds"), read
 * while the hole card ("PAR 4") is showing in the top-right corner. Nothing
 * else on any screen is counted.
 *
 * Up to kiosk 1.5.5 every "<n> yds" in the left half of the upper screen was a
 * player, on any screen that had two of them: a list of distances on a screen
 * that is not a round (tees and their yardages, say) was read as that many
 * players, a distance printed near the corner during a round added one, and
 * the Round Settings screen was counted as well.
 *
 * When the count is believed
 * --------------------------
 * A round's player count cannot go up: GSPro takes no new players once a round
 * has begun. So the count is settled once, from the first stretch of the round
 * (SETTLE_MIN_READINGS readings over SETTLE_MIN_MS), as the number the readings
 * agree on, and from then on it can only come down. A reading that shows more
 * players later in the round is ignored: it is something else on the screen.
 * Up to 1.5.5 any two matching readings in a row were believed, mid-round too.
 */

export type ScreenKind = 'unknown' | 'menu' | 'setup' | 'round' | 'range';

export interface OcrLine {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const RE_SETUP = /ROUND\s*SETTINGS/i;
const RE_SLOT = /Team\s*\/\s*Color/i;
const RE_EMPTY_SLOT = /Empty\s*Slot/i;
const RE_PAR = /\bPAR\s*[3-6]\b/i;
const RE_YDS = /\b\d+(?:\.\d+)?\s*yds\b/i;
const RE_RANGE = /DRIVING\s*RANGE|SIDE\s*SPIN|BACK\s*SPIN|PRACTICE\s*RANGE/i;
const RE_MENU = /^WELCOME$|quest for the perfect swing|^SELECT\s*COURSE$/i;

/** The corner the player list is looked for in, as shares of the screen. */
const CORNER_MAX_X = 0.45;
const CORNER_MAX_Y = 0.55;
/**
 * The list is one column against the left edge. A distance whose text starts
 * further right than this (a share of the screen width) from the leftmost one
 * belongs to something else, e.g. a banner across the middle of the screen.
 */
const COLUMN_WIDTH = 0.15;

function inCorner(l: OcrLine, w: number, h: number): boolean {
  return l.x < w * CORNER_MAX_X && l.y < h * CORNER_MAX_Y;
}

/** Two readings on the same line of the screen (one row read as two pieces). */
function sameRow(a: OcrLine, b: OcrLine): boolean {
  const half = Math.max(1, Math.min(a.h, b.h)) / 2;
  return Math.abs(a.y + a.h / 2 - (b.y + b.h / 2)) < half;
}

/**
 * The rows of the top-left player list: distances in the corner that sit in one
 * column against the left edge, one per line of the screen. Always a subset of
 * what kiosks up to 1.5.5 counted, so this can only lower a count.
 */
export function scoreboardRows(lines: OcrLine[], w: number, h: number): OcrLine[] {
  const distances = lines.filter((l) => inCorner(l, w, h) && RE_YDS.test(l.text));
  if (distances.length === 0) return [];
  const left = Math.min(...distances.map((l) => l.x));
  const column = distances.filter((l) => l.x - left <= w * COLUMN_WIDTH).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: OcrLine[] = [];
  for (const l of column) {
    if (rows.some((r) => sameRow(r, l))) continue;
    rows.push(l);
  }
  return rows;
}

export interface Classified {
  kind: ScreenKind;
  /** Round: rows in the top-left player list, null without the hole card. Setup: filled player slots (shown in Settings, never enforced). */
  playerCount: number | null;
  /** Round only: the rows that were counted, for the screenshot kept with an alert. */
  rows: OcrLine[];
}

export function classify(lines: OcrLine[], w: number, h: number): Classified {
  const texts = lines.map((l) => l.text);
  if (texts.some((t) => RE_SETUP.test(t))) {
    const slots = texts.filter((t) => RE_SLOT.test(t)).length;
    const empty = texts.filter((t) => RE_EMPTY_SLOT.test(t)).length;
    // An open dropdown lists "Empty Slot" twice; never go below the slots we saw.
    return { kind: 'setup', playerCount: Math.max(0, slots - Math.min(empty, slots)), rows: [] };
  }
  // Round: hole card (top-right) + player list (top-left). Transparent-HUD
  // layouts can hide the list, so a hole card alone is still "round".
  const topRight = lines.filter((l) => l.x > w * 0.6 && l.y < h * 0.15);
  const topLeft = lines.filter((l) => inCorner(l, w, h));
  const hasPar = topRight.some((l) => RE_PAR.test(l.text));
  // Recognising the screen is unchanged from 1.5.5: any two distances in the corner will do.
  const distances = topLeft.filter((l) => RE_YDS.test(l.text)).length;
  const rangeHit = topLeft.filter((l) => RE_RANGE.test(l.text)).length;
  if (rangeHit >= 1 && !hasPar) return { kind: 'range', playerCount: null, rows: [] };
  if (hasPar || distances >= 2) {
    // Players are counted only with the hole card on screen: two distances in the
    // corner are enough to call the screen a round (for Export and the idle clock,
    // as before), but they are not a player list unless a hole is being played.
    const rows = hasPar ? scoreboardRows(lines, w, h) : [];
    return { kind: 'round', playerCount: rows.length > 0 ? rows.length : null, rows };
  }
  if (texts.some((t) => RE_MENU.test(t.trim()))) return { kind: 'menu', playerCount: null, rows: [] };
  return { kind: 'unknown', playerCount: null, rows: [] };
}

// ---------- Settling a round's count ----------

/** Readings of the player list a round needs before its count is believed... */
export const SETTLE_MIN_READINGS = 8;
/** ...and the time they must span. At the kiosk's 2.5 s scan pace this is about 15 readings. */
export const SETTLE_MIN_MS = 45_000;
/** Scans stay fast for this long at most while a round has not settled (a HUD with no player list never will). */
export const SETTLE_GIVE_UP_MS = 3 * 60_000;
/** The lowest fifth of the readings is set aside (a row missed while the list was drawing). */
const LOW_OUTLIERS = 0.2;
const MAX_PLAYERS = 16;

/**
 * The player count a set of readings supports. `histogram[n]` is how many
 * readings showed n players. It is the lowest count once the lowest fifth is
 * set aside: for the answer to be too high, something extra has to have been
 * on screen in four readings out of five.
 */
export function supportedCount(histogram: number[]): number | null {
  const total = histogram.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  const skip = Math.floor(total * LOW_OUTLIERS);
  let seen = 0;
  for (let n = 0; n < histogram.length; n++) {
    seen += histogram[n];
    if (seen > skip) return n;
  }
  return null;
}

/** Follows one round at a time: when it began, what its readings were, what its player count is. */
export class RoundTracker {
  private id = 0;
  private open = false;
  private openedAt = 0;
  private firstReadingAt: number | null = null;
  private readings = 0;
  private histogram: number[] = [];
  private settled: number | null = null;

  /** A scan showed a round. `count` is the player list it read (null when the list was not on screen). */
  note(count: number | null, now: number): void {
    if (!this.open) {
      this.open = true;
      this.id++;
      this.openedAt = now;
      this.firstReadingAt = null;
      this.readings = 0;
      this.histogram = new Array(MAX_PLAYERS + 1).fill(0);
      this.settled = null;
    }
    if (count == null || count < 1) return;
    if (this.firstReadingAt == null) this.firstReadingAt = now;
    this.histogram[Math.min(count, MAX_PLAYERS)]++;
    this.readings++;
    const supported = supportedCount(this.histogram);
    if (supported == null) return;
    if (this.settled == null) {
      if (this.readings >= SETTLE_MIN_READINGS && now - this.firstReadingAt >= SETTLE_MIN_MS) this.settled = supported;
    } else if (supported < this.settled) {
      // Down only. More rows than the round began with are not more players.
      this.settled = supported;
    }
  }

  /** The round is over: the menu or the Round Settings screen is showing, or GSPro closed. */
  end(): void {
    this.open = false;
    this.settled = null;
  }

  /** A number for the round on screen, 0 when there is none. Changes with every new round. */
  get roundId(): number {
    return this.open ? this.id : 0;
  }

  /** The round's player count, null until it has settled. */
  get count(): number | null {
    return this.open ? this.settled : null;
  }

  /** A round has begun and its count is not settled yet: keep reading at the fast pace. */
  settling(now: number): boolean {
    return this.open && this.settled == null && now - this.openedAt < SETTLE_GIVE_UP_MS;
  }
}

// ---------- Whose round it is ----------

/**
 * A round is counted against the reservation that was being played when the
 * round began, and no other. The round a group left on the screen is not the
 * next member's: they have not chosen its players. Up to 1.5.5 the next member
 * to sign in was asked about the previous group's players.
 */
export class RoundOwner {
  private roundId = 0;
  private bookingId: string | null = null;

  /** Call on every evaluation, with the reservation being played now (null for none, or one with no limit). */
  owns(bookingId: string | null, roundId: number): boolean {
    if (roundId !== this.roundId) {
      this.roundId = roundId;
      this.bookingId = bookingId;
    }
    return roundId !== 0 && bookingId != null && this.bookingId === bookingId;
  }
}
