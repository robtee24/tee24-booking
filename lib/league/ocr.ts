/**
 * GSPro scorecard reader.
 *
 * Input: OCR lines (text + bounding box) from the kiosk's Windows OCR pass over
 * the GSPro scorecard screen. Output: one row per player with 18 hole scores,
 * plus whatever round settings the screen shows (mulligans, gimmes, greens).
 *
 * The parser is layout-tolerant: it groups words into visual rows by their y
 * position, finds the hole header (1…9 OUT 10…18 IN TOT) to learn column
 * positions when it can, and otherwise reads the 18 numbers in order while
 * using OUT / IN / TOTAL cells to self-check. Parsing runs on the server so
 * it can be tuned against real screenshots without shipping a kiosk release.
 */

export type OcrLine = { text: string; x: number; y: number; w: number; h: number };

/**
 * A row of scores on the card. `name` is "" when the scores were read and the
 * name was not: such a row is only taken for a player when it sits where a
 * player's row does, straight under Hole / Par / Index / Distance.
 */
export type ParsedPlayerRow = {
  name: string;
  holes: number[]; // 18
  front9: number;
  back9: number;
  total: number;
  /** OUT/IN/TOT read from the card (null when absent) */
  outCell: number | null;
  inCell: number | null;
  totalCell: number | null;
  /** Sums agree with the OUT/IN/TOT cells that were present */
  consistent: boolean;
  rowY: number;
};

export type ParsedSettings = {
  mulligans: boolean | null; // true = on, false = off, null = not shown
  gimmeFt: number | null; // 0 = off, null = not shown
  gimmeOff: boolean | null;
  greens: string | null;
  raw: string[];
};

/** A player row of the card's table, whether or not its scores could be read. */
export type CardRow = { label: string; y: number; read: boolean };

export type ParsedScorecard = {
  isScorecard: boolean;
  players: ParsedPlayerRow[];
  /**
   * Every player row the card shows under Hole / Par / Index / Distance, in
   * order; null when those labels were not read (the rows cannot be counted).
   */
  rows: CardRow[] | null;
  /** The card's table itself was found: the row of hole numbers, or the Hole / Par labels. */
  table: boolean;
  settings: ParsedSettings;
  par: number[] | null;
  warnings: string[];
  text: string[];
};

type Token = { text: string; cx: number; cy: number; x: number; y: number; w: number; h: number; num: number | null };

const RE_INT = /^\d{1,3}$/;
const RE_HOLE_HDR = /^(hole|holes|hole#|#)$/i;
const RE_OUT = /^(out|front|f9)$/i;
const RE_IN = /^(in|back|b9)$/i;
const RE_TOT = /^(tot|total|ttl|gross|score)$/i;
const RE_PAR = /^par$/i;
const RE_SKIP_ROW = /^(par|yds|yards|hdcp|hcp|handicap|index|si|net|putts|gir|fir|f\.i\.r|g\.i\.r|slope|rating|distance|meters|mtrs|m)$/i;

function tokenize(lines: OcrLine[]): Token[] {
  const out: Token[] = [];
  for (const l of lines) {
    const words = l.text.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    // Spread words across the line's box proportionally to their length.
    const totalChars = words.reduce((s, w) => s + w.length, 0) + (words.length - 1);
    let cursor = 0;
    for (const w of words) {
      const frac0 = cursor / Math.max(totalChars, 1);
      const frac1 = (cursor + w.length) / Math.max(totalChars, 1);
      const x = l.x + l.w * frac0;
      const wPx = Math.max(1, l.w * (frac1 - frac0));
      const clean = w.replace(/[|]/g, "").trim();
      const numText = clean.replace(/[oO]/g, "0").replace(/[lI]/g, "1");
      const num = RE_INT.test(numText) ? Number(numText) : null;
      out.push({ text: clean, cx: x + wPx / 2, cy: l.y + l.h / 2, x, y: l.y, w: wPx, h: l.h, num });
      cursor += w.length + 1;
    }
  }
  return out;
}

/** Group tokens into visual rows by vertical overlap. */
function groupRows(tokens: Token[]): Token[][] {
  const sorted = [...tokens].sort((a, b) => a.cy - b.cy || a.cx - b.cx);
  const rows: Token[][] = [];
  const medianH = median(sorted.map((t) => t.h)) || 20;
  for (const t of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0]!.cy - t.cy) <= medianH * 0.6) row.push(t);
    else rows.push([t]);
  }
  for (const r of rows) r.sort((a, b) => a.cx - b.cx);
  return rows;
}

function median(nums: number[]): number {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function sum(a: number[]) {
  return a.reduce((s, v) => s + v, 0);
}

/** The header row gives us x positions for holes 1-18 (+ OUT/IN/TOT) when GSPro draws one. */
function findHeader(rows: Token[][]): { holeX: number[]; outX: number | null; inX: number | null; totX: number | null; rowIndex: number } | null {
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    const nums = row.filter((t) => t.num != null && t.num >= 1 && t.num <= 18);
    if (nums.length < 12) continue;
    // Must contain 1..9 ascending in x somewhere.
    const seq = nums.map((t) => t.num as number);
    let ok = 0;
    let expect = 1;
    const holeX: number[] = [];
    for (const t of nums) {
      if (t.num === expect) {
        holeX.push(t.cx);
        ok++;
        expect++;
      }
    }
    if (ok < 15) continue;
    // Fill gaps by interpolation if 1-2 holes are missing.
    while (holeX.length < 18 && holeX.length >= 2) {
      const step = (holeX[holeX.length - 1]! - holeX[0]!) / (holeX.length - 1);
      holeX.push(holeX[holeX.length - 1]! + step);
    }
    void seq;
    const outX = row.find((t) => RE_OUT.test(t.text))?.cx ?? null;
    const inX = row.find((t) => RE_IN.test(t.text))?.cx ?? null;
    const totX = row.find((t) => RE_TOT.test(t.text))?.cx ?? null;
    return { holeX, outX, inX, totX, rowIndex: r };
  }
  return null;
}

/**
 * The gimme distance in feet (0 = off), or null when no value can be read.
 *
 * GSPro prints the value straight after the label and the next setting right
 * beside it: "Gimmes: 10   Wind: No Wind". So the first thing after the label
 * is the answer, and an "off" word counts only there; the "No" of the wind
 * setting is not the gimme setting.
 *
 * `gim` is the text from the label on, `mine` the same cut at the next
 * mulligan or green setting.
 */
function readGimme(gim: string, mine: string, label: RegExp): number | null {
  const rest = mine.replace(label, "").replace(/^\s*(?:(?:distance|dist|range|length)\b\.?\s*)?[:=–-]?\s*/i, "");
  if (/^(off|none|no|disabled)\b/i.test(rest)) return 0;
  // The same slips the hole reader forgives: "1O" and "lO" are 10.
  const first = (/^\S+/.exec(rest)?.[0] ?? "").replace(/[|]/g, "").replace(/[oO]/g, "0").replace(/[lI]/g, "1");
  const direct = /^(\d{1,2}(?:\.\d+)?)(?:ft|feet|['′’])?[.,;]?$/i.exec(first);
  if (direct) return Number(direct[1]);
  // No value right after the label. Look through the rest of the gimme's own
  // text, up to the next "Label:", and last of all for a distance in feet
  // further on (labels in one column, values in the next).
  const next = /[A-Za-z][A-Za-z ]*:/.exec(rest);
  const seg = next ? rest.slice(0, next.index) : rest;
  const FEET = /(?<![\d.])(\d{1,2}(?:\.\d+)?)\s*(?:ft|feet|['′’])/i;
  const m = FEET.exec(seg) ?? /(?<![\d./])(\d{1,2}(?:\.\d+)?)(?![\d/])/.exec(seg) ?? FEET.exec(gim);
  return m ? Number(m[1]) : null;
}

function readSettings(lines: OcrLine[]): ParsedSettings {
  const texts = lines.map((l) => l.text);
  const raw: string[] = [];
  let mulligans: boolean | null = null;
  let gimmeFt: number | null = null;
  let gimmeOff: boolean | null = null;
  let greens: string | null = null;

  const joined = texts.join(" \n ");
  const after = (re: RegExp) => {
    const m = re.exec(joined);
    return m ? joined.slice(m.index, m.index + 60) : null;
  };

  // A setting's own text stops where the next setting starts, so "Gimmes: 10 ft"
  // followed by "Mulligans: Off" is never read as gimmes off (and the other way round).
  const own = (s: string, next: RegExp) => {
    const m = next.exec(s.slice(1));
    return m ? s.slice(0, m.index + 1) : s;
  };
  const MUL_WORD = /mulligan[s]?/i;
  const GIM_WORD = /gimme[s]?|concede|auto\s*putt/i;
  const GRN_WORD = /green\s*(speed)?|stimp/i;

  const mul = after(MUL_WORD);
  if (mul) {
    raw.push(mul.trim());
    const read = (t: string): boolean | null => {
      if (/\b(off|none|no|disabled|0)\b/i.test(t)) return false;
      if (/\b(on|yes|enabled|unlimited|\d+\s*(per|\/)|\b[1-9]\d*\b)/i.test(t.replace(MUL_WORD, ""))) return true;
      return null;
    };
    // Its own text first; the wider window only when labels and values sit in separate columns.
    mulligans = read(own(mul, new RegExp(`${GIM_WORD.source}|${GRN_WORD.source}`, "i"))) ?? read(mul);
  }
  const gim = after(GIM_WORD);
  if (gim) {
    raw.push(gim.trim());
    const ft = readGimme(gim, own(gim, new RegExp(`${MUL_WORD.source}|${GRN_WORD.source}`, "i")), GIM_WORD);
    if (ft != null) {
      gimmeFt = ft;
      gimmeOff = ft === 0;
    }
  }
  const grn = after(GRN_WORD);
  if (grn) {
    raw.push(grn.trim());
    const m = /\b(slow|medium|normal|fast|very fast|tournament|\d{1,2}(?:\.\d)?)\b/i.exec(grn.replace(/green\s*(speed)?|stimp/i, ""));
    if (m) greens = m[1]!;
  }
  return { mulligans, gimmeFt, gimmeOff, greens, raw };
}

export function parseScorecard(lines: OcrLine[]): ParsedScorecard {
  const warnings: string[] = [];
  const text = lines.map((l) => l.text);
  const tokens = tokenize(lines);
  const rows = groupRows(tokens);
  const header = findHeader(rows);
  const column = labelColumn(lines);
  let players: ParsedPlayerRow[] = [];
  let par: number[] | null = null;

  for (let r = 0; r < rows.length; r++) {
    if (header && r === header.rowIndex) continue;
    const row = rows[r]!;
    const nums = row.filter((t) => t.num != null);
    if (nums.length < 15) continue;
    const words = row.filter((t) => t.num == null && !RE_HOLE_HDR.test(t.text) && !RE_OUT.test(t.text) && !RE_IN.test(t.text) && !RE_TOT.test(t.text));
    const before = words.filter((t) => t.cx < (nums[0]?.cx ?? Infinity));
    // Whatever the screen draws left of a name (a badge, an icon) is read as part of its line
    // ("{2B ROGER", "O SAM"). A name starts at the label column; what lies left of it is not the name.
    const atColumn = column ? before.filter((t) => t.cx >= column.lx) : before;
    const label = (atColumn.length ? atColumn : before)
      .map((t) => t.text)
      .join(" ")
      .trim();

    const isPar = RE_PAR.test(label) || (label === "" && !par && nums.every((t) => (t.num as number) >= 3 && (t.num as number) <= 5));
    if (isPar) {
      const holes = pickHoles(nums, header);
      if (holes) par = holes.holes;
      continue;
    }
    if (RE_SKIP_ROW.test(label.split(" ")[0] ?? "")) continue;
    // A numbers-only row that isn't par: a player whose name was not read, or yardages or the
    // handicap index whose label was not. Which of them is settled below, by where the row sits.

    // Yardage / handicap-index rows contain values a golfer never shoots on a hole.
    const playable = (p: ReturnType<typeof pickHoles>) => (p && p.holes.every((h) => h >= 1 && h <= 15) ? p : null);
    // A stray mark read as a number (the icon beside the name, say) shifts every
    // hole; the OUT and IN cells then say where the eighteen really are.
    const picked = playable(pickHoles(nums, header)) ?? pickHolesByTotals(nums);
    if (!picked) continue;
    const { holes, outCell, inCell, totalCell } = picked;
    const front9 = sum(holes.slice(0, 9));
    const back9 = sum(holes.slice(9));
    const total = front9 + back9;
    const consistent = (outCell == null || outCell === front9) && (inCell == null || inCell === back9) && (totalCell == null || totalCell === total);
    players.push({ name: label, holes, front9, back9, total, outCell, inCell, totalCell, consistent, rowY: row[0]!.cy });
  }

  const settings = readSettings(lines);
  const counted = cardRows(lines, column, header, players);
  const playerRows = counted?.rows ?? null;
  // A row without a name counts only where a player's row is; it takes the name found at that
  // place when there is one (a name the row grouping left out of the row).
  players = players.filter((p) => p.name || counted?.at.has(p));
  for (const p of players) if (!p.name) p.name = counted?.at.get(p) ?? "";
  const isScorecard = players.length > 0 || !!header || !!playerRows?.length || /scorecard|score\s*card/i.test(text.join(" "));
  if (!header) warnings.push("No hole header row found; holes read in order.");
  for (const p of players) if (!p.consistent) warnings.push(`${p.name || "A row whose name was not read"}: hole totals do not match the OUT/IN/TOTAL cells on the card.`);
  return { isScorecard, players, rows: playerRows, table: !!header || playerRows != null, settings, par, warnings, text };
}

const RE_TABLE_LABEL = /^(hole|par|index|distance)$/i;

/**
 * The player rows of the card's table, counted from where they sit and not
 * from what could be read in them. Hole, Par, Index and Distance are one under
 * the other at an even step; every row that follows at the same step and has
 * anything in it (a name, or a total at the right) is a player.
 *
 * This is how the server knows a card shows two players when it could read the
 * scores of one, or of neither.
 */
function cardRows(
  lines: OcrLine[],
  column: ReturnType<typeof labelColumn>,
  header: ReturnType<typeof findHeader>,
  players: ParsedPlayerRow[],
): { rows: CardRow[]; at: Map<ParsedPlayerRow, string> } | null {
  if (!column) return null;
  const { lx, lh, labs } = column;
  const cy = (l: OcrLine) => l.y + l.h / 2;
  const steps = labs.slice(1).map((l, i) => cy(l) - cy(labs[i]!));
  const p0 = Math.min(...steps);
  if (p0 < 1.3 * lh || p0 > 5 * lh) return null;
  // A label that was not read leaves a gap of two rows; count it as two.
  const pitch = sum(steps) / sum(steps.map((d) => Math.round(d / p0)));
  const lastCy = cy(labs[labs.length - 1]!);
  // The table ends a little past the last hole column (In and Total follow it).
  const colW = header && header.holeX.length >= 2 ? Math.abs(header.holeX[1]! - header.holeX[0]!) : 0;
  const right = header && colW ? Math.max(...header.holeX) + colW * 3 : Infinity;

  const found = new Map<number, { y: number; words: string[] }>();
  for (const l of lines) {
    const k = (cy(l) - lastCy) / pitch;
    const slot = Math.round(k);
    if (k < 0.6 || k > 8.4 || Math.abs(k - slot) > 0.35) continue;
    const text = l.text.trim();
    // A name starts at the label column, or left of it when the icon beside it was read too.
    const isName = /[A-Za-z]{2}/.test(text) && l.x >= lx - 6 * lh && l.x <= lx + 2 * lh;
    const isNumber = /^\d{1,3}$/.test(text) && l.x > lx && l.x + l.w <= right;
    if (!isName && !isNumber) continue;
    const row = found.get(slot) ?? { y: lastCy + slot * pitch, words: [] };
    if (isName) row.words.push(...text.split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z.'-]+$/.test(w)));
    found.set(slot, row);
  }
  const rows: CardRow[] = [];
  const at = new Map<ParsedPlayerRow, string>();
  for (let slot = 1; found.has(slot); slot++) {
    const r = found.get(slot)!;
    const read = players.find((p) => Math.abs(p.rowY - r.y) <= pitch * 0.45);
    if (read) at.set(read, r.words.join(" "));
    rows.push({ label: read?.name || r.words.join(" "), y: r.y, read: !!read });
  }
  return { rows, at };
}

/** The column the table's labels start in and their height, from Hole / Par / Index / Distance. */
function labelColumn(lines: OcrLine[]): { lx: number; lh: number; labs: OcrLine[] } | null {
  let labs = lines.filter((l) => RE_TABLE_LABEL.test(l.text.trim()) && l.h >= 5).sort((a, b) => a.y - b.y);
  if (labs.length < 2) return null;
  const lx = median(labs.map((l) => l.x));
  const lh = median(labs.map((l) => l.h));
  labs = labs.filter((l) => Math.abs(l.x - lx) <= 1.5 * lh);
  if (labs.length < 2) return null;
  return { lx, lh, labs };
}

/** From a row's numeric tokens, pick 18 hole scores (+ OUT/IN/TOT cells). */
function pickHoles(nums: Token[], header: ReturnType<typeof findHeader>): { holes: number[]; outCell: number | null; inCell: number | null; totalCell: number | null } | null {
  if (header && header.holeX.length === 18) {
    const holes: number[] = [];
    const used = new Set<Token>();
    const colW = Math.abs(header.holeX[1]! - header.holeX[0]!) || 40;
    for (const hx of header.holeX) {
      let best: Token | null = null;
      for (const t of nums) {
        if (used.has(t)) continue;
        if (Math.abs(t.cx - hx) <= colW * 0.55 && (!best || Math.abs(t.cx - hx) < Math.abs(best.cx - hx))) best = t;
      }
      if (!best) return pickHolesInOrder(nums);
      used.add(best);
      holes.push(best.num as number);
    }
    const near = (x: number | null) => {
      if (x == null) return null;
      let best: Token | null = null;
      for (const t of nums) if (!used.has(t) && Math.abs(t.cx - x) <= colW * 0.7 && (!best || Math.abs(t.cx - x) < Math.abs(best.cx - x))) best = t;
      return best ? (best.num as number) : null;
    };
    return { holes, outCell: near(header.outX), inCell: near(header.inX), totalCell: near(header.totX) };
  }
  return pickHolesInOrder(nums);
}

/**
 * No header: read numbers left→right. Shapes we accept:
 *  18                 → holes only
 *  9 OUT 9 IN TOT     → 21 numbers
 *  9 OUT 9 IN         → 20
 *  9 9 TOT            → 19
 * The OUT/IN cells are detected as "equals the sum of the preceding nine".
 */
function pickHolesInOrder(nums: Token[]): { holes: number[]; outCell: number | null; inCell: number | null; totalCell: number | null } | null {
  const v = nums.map((t) => t.num as number);
  if (v.length < 18) return null;
  const front = v.slice(0, 9);
  let i = 9;
  let outCell: number | null = null;
  if (v[i] === sum(front) && v.length - i - 1 >= 9) {
    outCell = v[i]!;
    i++;
  }
  const back = v.slice(i, i + 9);
  if (back.length < 9) return null;
  i += 9;
  let inCell: number | null = null;
  let totalCell: number | null = null;
  if (i < v.length && v[i] === sum(back)) {
    inCell = v[i]!;
    i++;
  }
  if (i < v.length) totalCell = v[i]!;
  return { holes: [...front, ...back], outCell, inCell, totalCell };
}

/**
 * Find the eighteen by the card's own arithmetic: nine playable scores followed
 * by their sum (OUT), then nine more followed by theirs (IN), wherever in the
 * row that run starts. Only used when the plain read gives no playable round.
 */
function pickHolesByTotals(nums: Token[]): { holes: number[]; outCell: number | null; inCell: number | null; totalCell: number | null } | null {
  const v = nums.map((t) => t.num as number);
  const playable = (a: number[]) => a.every((h) => h >= 1 && h <= 15);
  for (let s = 0; s + 20 <= v.length; s++) {
    const front = v.slice(s, s + 9);
    const back = v.slice(s + 10, s + 19);
    if (!playable(front) || !playable(back) || v[s + 9] !== sum(front) || v[s + 19] !== sum(back)) continue;
    return { holes: [...front, ...back], outCell: v[s + 9]!, inCell: v[s + 19]!, totalCell: s + 20 < v.length ? v[s + 20]! : null };
  }
  return null;
}

/**
 * The kiosk's read of the screen as text for the server log: one "x,y,w,h text"
 * entry per OCR line, packed into chunks short enough for one log record each.
 * A card that is turned away is not saved, so this is the only trace of what
 * the reader was given.
 */
export function describeOcrLines(lines: unknown, chunkChars = 3000): string[] {
  if (!Array.isArray(lines)) return [];
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : "?");
  const chunks: string[] = [];
  let cur = "";
  for (const l of lines.slice(0, 500) as Partial<OcrLine>[]) {
    const entry = `${n(l?.x)},${n(l?.y)},${n(l?.w)},${n(l?.h)} ${String(l?.text ?? "").slice(0, 200)}`;
    if (cur && cur.length + entry.length + 3 > chunkChars) {
      chunks.push(cur);
      cur = "";
    }
    cur = cur ? `${cur} ¦ ${entry}` : entry;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

/* ───────────── Course ───────────── */

/** Schedule slots whose course hasn't been announced ("Course TBA", "TBD", empty). */
export function isPlaceholderCourse(name: string | null | undefined): boolean {
  const n = (name ?? "").trim();
  return !n || /^(course\s*)?(tba|tbd)\b/i.test(n);
}

/** Words that GSPro course names add or drop freely ("Pebble Beach Golf Links" vs "Pebble Beach GL"). */
const COURSE_FILLER = new Set(["the", "golf", "links", "club", "course", "country", "cc", "gc", "gl", "resort", "and", "at", "of", "gsp", "gspro"]);

function courseWords(s: string): string[] {
  // "Hell's" and "Hells" are the same word.
  return s.toLowerCase().replace(/['’`]/g, "").replace(/[^a-z0-9]+/g, " ").split(" ").filter(Boolean);
}

/**
 * The names a scheduled course may show under. "DPC Sodgrass (TPC Sawgrass)"
 * is listed in GSPro under either name, so both count.
 */
export function courseAliases(name: string): string[] {
  const m = /^(.*?)\(([^)]*)\)(.*)$/.exec(name);
  if (!m) return [name.trim()].filter(Boolean);
  return [`${m[1]} ${m[3]}`.trim(), m[2]!.trim()].filter(Boolean);
}

/** Levenshtein distance ≤ 1 (OCR drops or swaps the odd letter). */
function nearlyEqual(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/**
 * Does the screen show the expected course? Every significant word of the
 * scheduled name must appear on screen (long words may be one letter off), or
 * the words run together ("PebbleBeach"). Single letters ("A.L. Gustin") are
 * not required, and a name with an alias in brackets matches on either name.
 */
export function courseOnCard(expected: string, lines: OcrLine[] | string[]): boolean {
  const text = (lines as (OcrLine | string)[]).map((l) => (typeof l === "string" ? l : l.text)).join(" ");
  const seen = courseWords(text);
  const squashed = seen.join("");
  return courseAliases(expected).some((name) => {
    const all = courseWords(name);
    const want = all.filter((w) => !COURSE_FILLER.has(w));
    const full = want.length ? want : all;
    if (!full.length) return false;
    const long = full.filter((w) => w.length > 1);
    const need = long.length ? long : full;
    if (squashed.includes(full.join("")) || squashed.includes(need.join(""))) return true;
    // One letter off is allowed for long words, but never the first letter:
    // "Gustin" and "Austin" are two different courses in the same season.
    return need.every((w) => seen.some((s) => s === w || (w.length >= 5 && s[0] === w[0] && nearlyEqual(s, w))));
  });
}

/* ───────────── Settings policy ───────────── */

export type SettingsCheck = { ok: boolean; hard: string[]; soft: string[] };

/**
 * Compare what the card shows to the league's settings. Nothing here turns a
 * card away (owner's rule, 27 Dec 2026: no scorecard is refused for gimmes or
 * mulligans). A setting that differs, or cannot be seen on this screen, is a
 * note that is saved with the score for staff (`soft`); `hard` is always empty
 * and is kept because saved scores and the kiosk read it.
 */
export function checkSettings(s: ParsedSettings, required: { mulligans: boolean; gimmeDistanceFt: number; greenSpeed?: string | null }): SettingsCheck {
  const hard: string[] = [];
  const soft: string[] = [];
  // `mulligans: true` means the league allows them (for a misread only), so the
  // card passes whether the setting shows on, off or not at all. `false` means
  // the round must be played with mulligans off.
  if (!required.mulligans) {
    if (s.mulligans == null) soft.push("Mulligan setting not visible on this screen.");
    else if (s.mulligans) soft.push("The card shows mulligans ON; the league plays with mulligans off.");
  }
  // The league's gimme distance is the most a round should use. Shorter gimmes,
  // or none, only make the round harder.
  if (s.gimmeFt == null) soft.push("Gimme distance not visible on this screen.");
  else if (s.gimmeFt > required.gimmeDistanceFt) soft.push(`The card shows gimmes at ${s.gimmeFt} ft; the league plays ${required.gimmeDistanceFt} ft or less.`);
  if (required.greenSpeed) {
    if (s.greens == null) soft.push("Green speed not visible on this screen.");
    else if (s.greens.toLowerCase() !== required.greenSpeed.toLowerCase()) soft.push(`The card shows greens at ${s.greens}; the league plays ${required.greenSpeed}.`);
  }
  return { ok: hard.length === 0, hard, soft };
}
