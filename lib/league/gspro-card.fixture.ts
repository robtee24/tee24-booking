import type { OcrLine } from "./ocr";

/**
 * The GSPro scorecard as the bays show it (A.L. Gustin, 23 Dec 2026): the
 * table, then a ROUND SETTINGS footer of "Label: value" cells in two rows.
 * Positions were measured on a photo of the bay screen and scaled to 1920 px.
 *
 * A reconstruction: the text is what the card shows, grouped into lines the
 * ways a screen reader might group it. It is not a recording of what a bay's
 * screen reader returned for this card (a rejected card is not saved).
 */
export type Cell = [text: string, cx: number];
const PX = 1920 / 1024;
const CHAR_W = 7.2;
const FRONT_X = [273, 310, 346, 381, 417, 452, 487, 522, 556];
const BACK_X = [626, 661, 696, 731, 766, 801, 836, 869, 902];
function tableRow(label: Cell, front: (string | number)[], out: string | number | null, back: (string | number)[], inn: string | number | null, tail: Cell[] = []): Cell[] {
  const c: Cell[] = [label];
  front.forEach((v, i) => c.push([String(v), FRONT_X[i]!]));
  if (out != null) c.push([String(out), 591]);
  back.forEach((v, i) => c.push([String(v), BACK_X[i]!]));
  if (inn != null) c.push([String(inn), 937]);
  return [...c, ...tail];
}
/** The whole visual row as one OCR line. */
function asRow(cs: Cell[], y: number, h = 12): OcrLine {
  const x1 = Math.min(...cs.map(([t, cx]) => cx - (t.length * CHAR_W) / 2));
  const x2 = Math.max(...cs.map(([t, cx]) => cx + (t.length * CHAR_W) / 2));
  return { text: cs.map(([t]) => t).join(" "), x: Math.round(x1 * PX), y: Math.round((y - h / 2) * PX), w: Math.round((x2 - x1) * PX), h: Math.round(h * PX) };
}
/** Every cell as its own OCR line. */
function asCells(cs: Cell[], y: number, h = 12): OcrLine[] {
  return cs.map(([t, cx]) => ({ text: t, x: Math.round((cx - (t.length * CHAR_W) / 2) * PX), y: Math.round((y - h / 2) * PX), w: Math.round(t.length * CHAR_W * PX), h: Math.round(h * PX) }));
}
export const COLIN_HOLES = [5, 4, 4, 4, 4, 4, 4, 5, 5, 3, 4, 5, 4, 5, 5, 5, 5, 6];
export const GUSTIN_PAR = [5, 3, 4, 4, 3, 4, 4, 4, 4, 3, 4, 5, 3, 4, 4, 4, 4, 4];
export const GUSTIN = {
  hole: tableRow(["Hole", 115], [1, 2, 3, 4, 5, 6, 7, 8, 9], "Out", [10, 11, 12, 13, 14, 15, 16, 17, 18], "In"),
  par: tableRow(["Par", 110], GUSTIN_PAR.slice(0, 9), 35, GUSTIN_PAR.slice(9), 35, [["70", 968]]),
  index: tableRow(["Index", 117], [9, 17, 1, 7, 11, 3, 15, 5, 13], null, [16, 8, 6, 18, 4, 2, 12, 10, 14], null),
  distance: tableRow(["Distance", 126], [459, 154, 341, 357, 171, 365, 279, 339, 326], 2791, [165, 395, 499, 178, 350, 336, 300, 372, 369], 2963, [["5753", 968]]),
  colin: tableRow(["COLIN", 120], COLIN_HOLES.slice(0, 9), 39, COLIN_HOLES.slice(9), 42, [["81", 967], ["+11", 998]]),
};
const TABLE_Y = { hole: 273, par: 304, index: 334, distance: 365, colin: 395 } as const;
const FOOT_1: Cell[] = [["Game Type: STROKE PLAY", 155], ["Stimp: 9", 264], ["Tees: Yellow 5753yd", 444], ["Pins: Thursday", 573], ["Gimmes: 10", 711], ["Wind: No Wind", 865]];
const FOOT_2: Cell[] = [["Course Type: Medium", 147], ["Firmness: (FW) Firm(G) Med", 308], ["Mulligans: Yes", 425], ["Elevation: Course (801ft)", 596], ["Date: 12/23/2026", 723], ["Play Mode: FORCE REALISTIC", 900]];
const HEAD: OcrLine[] = [
  ...asCells([["Colin", 30], ["+11", 215]], 108),
  ...asCells([["GS PRO", 527], ["IDRA", 720], ["A.L. Gustin Golf", 988]], 133),
  ...asCells([["A.L. GUSTIN GOLF COURSE", 232]], 223, 16),
  ...asCells([["Built By: PHNTM2233", 163], ["GS PRO", 593], ["RATE COURSE", 760], ["PLAY AGAIN!", 859], ["Statistics", 960]], 244),
];
export type Layout = "rows" | "cells" | "columns";
/** The footer read a row at a time, a cell at a time, or a column at a time. */
function gustinFooter(layout: Layout, row1: Cell[] = FOOT_1): OcrLine[] {
  const title = asCells([["ROUND SETTINGS", 139]], 653);
  if (layout === "rows") return [...title, asRow(row1, 675, 9), asRow(FOOT_2, 697, 9)];
  if (layout === "cells") return [...title, ...asCells(row1, 675, 9), ...asCells(FOOT_2, 697, 9)];
  return [...title, ...row1.flatMap((c, i) => [...asCells([c], 675, 9), ...asCells([FOOT_2[i]!], 697, 9)])];
}
export function gustinCard(opts: { table?: "rows" | "cells"; footer?: Layout; colin?: Cell[]; row1?: Cell[] } = {}): OcrLine[] {
  const rows = { ...GUSTIN, colin: opts.colin ?? GUSTIN.colin };
  const table = (Object.keys(TABLE_Y) as (keyof typeof TABLE_Y)[]).flatMap((k) => (opts.table === "cells" ? asCells(rows[k], TABLE_Y[k]) : [asRow(rows[k], TABLE_Y[k])]));
  return [...HEAD, ...table, ...gustinFooter(opts.footer ?? "rows", opts.row1)];
}
export const footRow1 = (gimmes: string): Cell[] => FOOT_1.map((c) => (c[0].startsWith("Gimmes") ? [gimmes, c[1]] : c));
export const WINTER_LEAGUE = { mulligans: true, gimmeDistanceFt: 10, greenSpeed: null };
