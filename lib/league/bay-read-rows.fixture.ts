import type { OcrLine } from "./ocr";
import { BAY_READ_2026_12_27 } from "./bay-read-2026-12-27.fixture";

/**
 * The real read again, with what kiosk 1.5.13 is built to add to it: each hole's score of both
 * player rows as a line of its own under its hole number, and Roger's Out. The scores are made
 * up to fit the card's real totals (38 + 37 = 75, and 49 + 44 = 93); everything else, the
 * places included, is the real read. This is what the server would make of that bay's card if
 * the kiosk's second read does there what it does on the bench pictures. It has not been seen to.
 */
export function bayReadWithRows(): OcrLine[] {
  const first = [3, 4, 4, 5, 3, 5, 5, 5, 4, 3, 3, 6, 3, 4, 5, 4, 5, 4];
  const roger = [6, 4, 5, 6, 5, 6, 5, 6, 6, 4, 5, 7, 4, 5, 4, 5, 5, 5];
  const cx = (i: number) => (i < 9 ? 480 + 60 * i : 1080 + 60 * (i - 9));
  const cell = (v: number, x: number, y: number): OcrLine => ({ text: String(v), x: x - 5 * String(v).length, y, w: 10 * String(v).length, h: 14 });
  return [
    // The circle round the first player's birdie on 11 was read as a letter O; the second read puts the score there.
    ...BAY_READ_2026_12_27.filter((l) => !(l.text === "O" && l.w === 40 && l.h === 40)),
    ...first.map((v, i) => cell(v, cx(i), 509)),
    ...roger.map((v, i) => cell(v, cx(i), 561)),
    cell(49, 1020, 561),
  ];
}
