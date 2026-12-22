/**
 * The gift certificate: one landscape US Letter page, as a PDF.
 *
 * Laid out to be printed and handed over: who it is for and who it is from, what
 * the gift is, and three steps to redeem it (with a code to scan). The words that
 * describe the gift come from lib/gift.ts, so the page, the email and the signup
 * form all say the same thing.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import QRCode from "qrcode";
import { format } from "date-fns";
import { CERTIFICATE_LOGO_PNG_BASE64, CERTIFICATE_LOGO_SIZE, CERTIFICATE_PHOTO_JPG_BASE64 } from "@/lib/gift-certificate-assets";
import { giftDurationLabel, giftHighlights, giftProductName, phoneEnding } from "@/lib/gift";

export type GiftCertificateData = {
  number: string;
  recipientName: string;
  recipientPhone: string;
  buyerName: string;
  message: string | null;
  planName: string;
  productType: string;
  guestCount: number;
  months: number | null;
  visitsPerPeriod: number | null;
  /** One month (or one pass) with guests, before any discount and before tax. */
  unitCents: number;
  /** What was paid before tax, after any discount: the value printed on the certificate. */
  subtotalCents: number;
  /** Bought at a discounted rate that needs an ID: the recipient is told to have it ready. */
  discountIdRequired?: boolean;
  purchasedAt: Date;
  expiresAt: Date | null;
  locationName: string;
  locationPhone: string | null;
  locationEmail: string | null;
  /** Where the code to scan leads. */
  redeemUrl: string;
  /** The address to type, without https://. */
  redeemShortUrl: string;
};

const PAGE_W = 792;
const PAGE_H = 612;
const MARGIN = 44;

const GREEN = rgb(98 / 255, 203 / 255, 38 / 255); // the logo's green
const GREEN_DEEP = rgb(0.18, 0.5, 0.08); // the same green, dark enough for small text on white
const GREEN_TINT = rgb(0.955, 0.985, 0.935);
const INK = rgb(0.06, 0.07, 0.06);
const BODY = rgb(0.27, 0.3, 0.29);
const MUTED = rgb(0.47, 0.5, 0.49);
const HAIRLINE = rgb(0.86, 0.88, 0.86);
const NIGHT = rgb(0.035, 0.09, 0.05); // footer
const WHITE = rgb(1, 1, 1);

const money = (cents: number) => (cents % 100 === 0 ? `$${(cents / 100).toLocaleString("en-US")}` : `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** The built-in PDF fonts only know Western European characters. Keep what they can draw. */
function printable(font: PDFFont, text: string): string {
  let out = "";
  for (const ch of text.normalize("NFC").replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\s+/g, " ")) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      const plain = ch.normalize("NFKD").replace(/[^\x20-\x7E]/g, "");
      out += plain;
    }
  }
  return out.trim();
}

type TextOpts = { font: PDFFont; size: number; color: RGB; tracking?: number };

function textWidth(text: string, o: TextOpts): number {
  return o.font.widthOfTextAtSize(text, o.size) + (o.tracking ?? 0) * Math.max(0, text.length - 1);
}

/** Draw one line. `align` places it by its left edge, centre or right edge at `x`. */
function line(page: PDFPage, text: string, x: number, y: number, o: TextOpts, align: "left" | "center" | "right" = "left"): number {
  const w = textWidth(text, o);
  let cx = align === "left" ? x : align === "center" ? x - w / 2 : x - w;
  if (!o.tracking) {
    page.drawText(text, { x: cx, y, size: o.size, font: o.font, color: o.color });
    return w;
  }
  for (const ch of text) {
    page.drawText(ch, { x: cx, y, size: o.size, font: o.font, color: o.color });
    cx += o.font.widthOfTextAtSize(ch, o.size) + o.tracking;
  }
  return w;
}

function wrap(text: string, maxWidth: number, o: TextOpts, maxLines = 3): string[] {
  const words = text.split(" ").filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (textWidth(next, o) <= maxWidth || !cur) cur = next;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1]!;
  while (last.length > 1 && textWidth(`${last}...`, o) > maxWidth) last = last.slice(0, -1).trimEnd();
  kept[maxLines - 1] = `${last}...`;
  return kept;
}

/** The largest size, from `max` down to `min`, at which the text fits the width. */
function fit(text: string, maxWidth: number, font: PDFFont, max: number, min: number, tracking = 0): number {
  let size = max;
  while (size > min && textWidth(text, { font, size, color: INK, tracking }) > maxWidth) size -= 0.5;
  return size;
}

/** A rounded rectangle. (x, y) is its bottom-left corner, like everything else on the page. */
function roundedRect(page: PDFPage, x: number, y: number, w: number, h: number, r: number, style: { fill?: RGB; stroke?: RGB; strokeWidth?: number; opacity?: number }) {
  const path = `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`;
  page.drawSvgPath(path, { x, y: y + h, color: style.fill, opacity: style.opacity, borderColor: style.stroke, borderWidth: style.stroke ? style.strokeWidth ?? 1 : 0 });
}

/** The scannable code, as dark squares on whatever is behind it. */
function drawQr(page: PDFPage, text: string, x: number, y: number, size: number, color: RGB) {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const cell = size / n;
  let path = "";
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      if (!qr.modules.data[row * n + col]) continue;
      // Run consecutive dark cells together so the squares have no hairline gaps between them.
      let end = col;
      while (end + 1 < n && qr.modules.data[row * n + end + 1]) end++;
      path += `M ${(col * cell).toFixed(3)} ${(row * cell).toFixed(3)} h ${((end - col + 1) * cell).toFixed(3)} v ${(cell + 0.02).toFixed(3)} h ${(-(end - col + 1) * cell).toFixed(3)} Z `;
      col = end;
    }
  }
  page.drawSvgPath(path, { x, y: y + size, color });
}

function describe(d: GiftCertificateData): string {
  const who = d.guestCount === 1 ? "a guest" : `${d.guestCount} guests`;
  if (d.productType === "DAY_PASS") {
    return `A full day at ${d.locationName}: 24 hours on the simulators from the moment you redeem it, any day you choose.${d.guestCount > 0 ? ` Bring ${who} along.` : ""}`;
  }
  const guests = d.guestCount > 0 ? ` Bring ${who} every time you play.` : "";
  const length = d.months === 12 ? "a full year" : d.months === 1 ? "one month" : `${d.months} months`;
  const visits = d.visitsPerPeriod ? `${d.visitsPerPeriod} visits every month` : "unlimited play";
  return `${length[0]!.toUpperCase()}${length.slice(1)} of ${visits} at ${d.locationName}, with your own access to the simulators around the clock.${guests}`;
}

export async function renderGiftCertificatePdf(d: GiftCertificateData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Tee24 gift certificate ${d.number}`);
  pdf.setAuthor("Tee24 Indoor Golf");
  pdf.setSubject(`A gift for ${d.recipientName}`);
  const page = pdf.addPage([PAGE_W, PAGE_H]);

  const [sans, sansBold, serifItalic, serifBoldItalic, photo, logo] = await Promise.all([
    pdf.embedFont(StandardFonts.Helvetica),
    pdf.embedFont(StandardFonts.HelveticaBold),
    pdf.embedFont(StandardFonts.TimesRomanItalic),
    pdf.embedFont(StandardFonts.TimesRomanBoldItalic),
    pdf.embedJpg(Buffer.from(CERTIFICATE_PHOTO_JPG_BASE64, "base64")),
    pdf.embedPng(Buffer.from(CERTIFICATE_LOGO_PNG_BASE64, "base64")),
  ]);

  const described = { planName: d.planName, productType: d.productType, guestCount: d.guestCount, months: d.months };
  const isPass = d.productType === "DAY_PASS";

  // ── Layout bands, bottom to top ───────────────────────────────────────────
  const FOOTER_H = 34;
  const FINE_Y = FOOTER_H + 9; // baseline of the lower line of small print
  const PANEL_Y = FOOTER_H + 34;
  const PANEL_H = 118;
  const PHOTO_W = 328;
  const PHOTO_Y = PANEL_Y + PANEL_H + 14;
  const PHOTO_X = PAGE_W - PHOTO_W;
  const PHOTO_H = PAGE_H - PHOTO_Y;
  const TEXT_W = PHOTO_X + 60 - MARGIN; // the photo's left edge has faded to paper, so text may run a little into it

  // ── Photo panel (top right, bleeding off the page) ────────────────────────
  page.drawImage(photo, { x: PHOTO_X, y: PHOTO_Y, width: PHOTO_W, height: PHOTO_H });

  // Value, on the photo.
  const valueBig = money(d.subtotalCents);
  const valueSmall = isPass ? (d.guestCount > 0 ? `Day pass with ${d.guestCount === 1 ? "a guest" : `${d.guestCount} guests`}` : "One day pass") : d.months === 1 ? "1 month of membership" : `${d.months} months at ${money(d.months ? Math.round(d.subtotalCents / d.months) : d.unitCents)}`;
  const boxW = Math.max(132, textWidth(valueSmall, { font: sans, size: 8.5, color: WHITE }) + 28);
  const boxH = 64;
  const boxX = PAGE_W - MARGIN - boxW;
  const boxY = PAGE_H - 36 - boxH;
  roundedRect(page, boxX, boxY, boxW, boxH, 10, { fill: GREEN });
  const bigSize = fit(valueBig, boxW - 70, sansBold, 27, 16);
  const bigW = textWidth(valueBig, { font: sansBold, size: bigSize, color: WHITE });
  const tagW = textWidth("VALUE", { font: sansBold, size: 8.5, color: WHITE, tracking: 1.6 });
  const rowX = boxX + (boxW - (bigW + 7 + tagW)) / 2;
  line(page, valueBig, rowX, boxY + 30, { font: sansBold, size: bigSize, color: WHITE });
  line(page, "VALUE", rowX + bigW + 7, boxY + 31, { font: sansBold, size: 8.5, color: WHITE, tracking: 1.6 });
  line(page, valueSmall, boxX + boxW / 2, boxY + 13, { font: sans, size: 8.5, color: WHITE }, "center");

  // Redeem-by date, on the darkened foot of the photo.
  if (d.expiresAt) {
    line(page, "REDEEM BY", PAGE_W - MARGIN, PHOTO_Y + 31, { font: sansBold, size: 7.5, color: GREEN, tracking: 2 }, "right");
    line(page, format(d.expiresAt, "MMMM d, yyyy").toUpperCase(), PAGE_W - MARGIN, PHOTO_Y + 14, { font: sansBold, size: 12.5, color: WHITE, tracking: 1.2 }, "right");
  }

  // ── Masthead ──────────────────────────────────────────────────────────────
  const logoH = 62;
  const logoW = (logoH * CERTIFICATE_LOGO_SIZE.width) / CERTIFICATE_LOGO_SIZE.height;
  const top = PAGE_H - 34;
  page.drawImage(logo, { x: MARGIN, y: top - logoH, width: logoW, height: logoH });
  const mastX = MARGIN + logoW + 18;
  line(page, "GIFT CERTIFICATE", mastX, top - 24, { font: sansBold, size: 12.5, color: INK, tracking: 4.2 });
  page.drawRectangle({ x: mastX, y: top - 36, width: 46, height: 2.6, color: GREEN });
  line(page, printable(sans, d.locationName), mastX, top - 53, { font: sans, size: 9.5, color: MUTED });

  // ── The gift ──────────────────────────────────────────────────────────────
  const title = printable(sansBold, giftProductName(described)).toUpperCase();
  const titleSize = fit(title, TEXT_W, sansBold, 41, 22, -0.6);
  let y = top - logoH - 26 - titleSize * 0.74;
  line(page, title, MARGIN - 1.5, y, { font: sansBold, size: titleSize, color: INK, tracking: -0.6 });
  y -= 25;
  line(page, giftDurationLabel(described).toUpperCase(), MARGIN, y, { font: sansBold, size: 13.5, color: GREEN_DEEP, tracking: 2.6 });
  y -= 21;
  const bodyOpts: TextOpts = { font: sans, size: 10.5, color: BODY };
  for (const l of wrap(printable(sans, describe(d)), TEXT_W - 70, bodyOpts, 2)) {
    line(page, l, MARGIN, y, bodyOpts);
    y -= 14.5;
  }

  // Three things the gift includes.
  y -= 13;
  const colW = 126;
  giftHighlights({ ...described, visitsPerPeriod: d.visitsPerPeriod }).forEach(([big, small], i) => {
    const x = MARGIN + i * (colW + 16);
    if (i > 0) page.drawRectangle({ x: x - 16, y: y - 15, width: 0.8, height: 34, color: HAIRLINE });
    line(page, big.toUpperCase(), x, y, { font: sansBold, size: 19, color: GREEN_DEEP, tracking: -0.2 });
    line(page, small.toUpperCase(), x, y - 13.5, { font: sansBold, size: 7, color: MUTED, tracking: 1.3 });
  });

  // ── For / from ────────────────────────────────────────────────────────────
  y -= 49;
  line(page, "PRESENTED TO", MARGIN, y, { font: sansBold, size: 7.5, color: MUTED, tracking: 2.4 });
  const name = printable(serifBoldItalic, d.recipientName) || "You";
  const nameSize = fit(name, TEXT_W - 40, serifBoldItalic, 35, 20);
  y -= nameSize * 0.72 + 9;
  line(page, name, MARGIN, y, { font: serifBoldItalic, size: nameSize, color: INK });
  y -= 11;
  page.drawRectangle({ x: MARGIN, y, width: Math.min(TEXT_W - 40, Math.max(190, textWidth(name, { font: serifBoldItalic, size: nameSize, color: INK }) + 28)), height: 0.9, color: GREEN });
  y -= 18;
  const fromLabel = line(page, "A GIFT FROM", MARGIN, y + 1, { font: sansBold, size: 7.5, color: MUTED, tracking: 2.4 });
  const from = printable(serifItalic, d.buyerName);
  line(page, from, MARGIN + fromLabel + 10, y - 1, { font: serifItalic, size: fit(from, TEXT_W - fromLabel - 60, serifItalic, 15, 10), color: INK });
  const note = d.message ? printable(serifItalic, d.message) : "";
  if (note) {
    const noteOpts: TextOpts = { font: serifItalic, size: 11, color: BODY };
    y -= 17;
    for (const l of wrap(`"${note}"`, TEXT_W - 90, noteOpts, 2)) {
      line(page, l, MARGIN, y, noteOpts);
      y -= 13;
    }
  }

  // ── How to redeem ─────────────────────────────────────────────────────────
  const panelX = MARGIN - 10;
  const panelW = PAGE_W - 2 * panelX;
  roundedRect(page, panelX, PANEL_Y, panelW, PANEL_H, 12, { fill: GREEN_TINT, stroke: GREEN, strokeWidth: 1 });
  line(page, "HOW TO REDEEM", panelX + 20, PANEL_Y + PANEL_H - 22, { font: sansBold, size: 8.5, color: GREEN_DEEP, tracking: 2.6 });
  line(page, d.discountIdRequired ? "Nothing to pay. No card needed. This gift uses a discounted rate, so have your qualifying ID ready to upload." : "Nothing to pay. No card needed.", panelX + 20 + textWidth("HOW TO REDEEM", { font: sansBold, size: 8.5, color: INK, tracking: 2.6 }) + 14, PANEL_Y + PANEL_H - 22, { font: sans, size: 8.5, color: BODY });

  const qrSize = 78;
  const qrPad = 7;
  const qrX = panelX + panelW - 18 - qrSize - qrPad;
  const qrY = PANEL_Y + (PANEL_H - qrSize) / 2 + 4;
  roundedRect(page, qrX - qrPad, qrY - qrPad, qrSize + 2 * qrPad, qrSize + 2 * qrPad, 7, { fill: WHITE, stroke: HAIRLINE, strokeWidth: 0.8 });
  drawQr(page, d.redeemUrl, qrX, qrY, qrSize, INK);
  line(page, "SCAN TO REDEEM", qrX + qrSize / 2, qrY - qrPad - 10, { font: sansBold, size: 6.3, color: GREEN_DEEP, tracking: 1.5 }, "center");

  const ending = phoneEnding(d.recipientPhone);
  const steps: Array<[string, string]> = [
    [`Go to ${d.redeemShortUrl}`, "Or point your phone's camera at the code on the right."],
    ["Enter your mobile number", `This gift is waiting for the number ending in ${ending}. We text it a code to confirm it's you.`],
    [isPass ? "Finish and play" : "Finish up", isPass ? "Add your details and sign the waiver. Your 24 hours start then, so redeem it on the day you want to play." : "New here? Add your details and your membership starts that day. Already a member? It goes toward your payments."],
  ];
  const stepsLeft = panelX + 20;
  const stepsRight = qrX - qrPad - 22;
  const stepW = (stepsRight - stepsLeft) / 3;
  const stepTop = PANEL_Y + PANEL_H - 50;
  steps.forEach(([head, body], i) => {
    const sx = stepsLeft + i * stepW;
    page.drawCircle({ x: sx + 9, y: stepTop + 3.5, size: 9, color: GREEN });
    line(page, String(i + 1), sx + 9, stepTop, { font: sansBold, size: 10, color: WHITE }, "center");
    const tx = sx + 26;
    const tw = stepW - 26 - 14;
    const headOpts: TextOpts = { font: sansBold, size: fit(printable(sansBold, head), tw, sansBold, 10, 7.5), color: INK };
    line(page, printable(sansBold, head), tx, stepTop, headOpts);
    const stepOpts: TextOpts = { font: sans, size: 8.3, color: BODY };
    wrap(body, tw, stepOpts, 4).forEach((l, j) => line(page, l, tx, stepTop - 14 - j * 10.6, stepOpts));
  });

  // ── Small print ───────────────────────────────────────────────────────────
  const fine: TextOpts = { font: sans, size: 6.6, color: MUTED };
  const issued = format(d.purchasedAt, "MMMM d, yyyy");
  const until = d.expiresAt ? format(d.expiresAt, "MMMM d, yyyy") : null;
  const terms = isPass
    ? "The pass covers 24 hours from the moment it is redeemed."
    : `The membership starts the day it is redeemed and ends by itself ${d.months === 1 ? "one month" : d.months === 12 ? "one year" : `${d.months} months`} later. It never renews and nothing is charged.`;
  line(page, printable(sans, `Certificate ${d.number}  ·  Issued ${issued}${until ? `  ·  Redeem by ${until}` : ""}  ·  Valid at ${d.locationName} only`), MARGIN, FINE_Y + 10, { ...fine, font: sansBold });
  line(page, printable(sans, `${terms} For the person named above; redeemed with the mobile number it was bought for. Not redeemable for cash.`), MARGIN, FINE_Y, fine);

  // ── Footer ────────────────────────────────────────────────────────────────
  page.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: FOOTER_H, color: NIGHT });
  const parts = ["TEE24 INDOOR GOLF", "Open 24/7", "tee24.golf", d.locationPhone, d.locationEmail].filter((p): p is string => !!p).map((p) => printable(sans, p));
  const partOpts = (i: number): TextOpts => (i === 0 ? { font: sansBold, size: 8.5, color: WHITE, tracking: 1.8 } : { font: sans, size: 8.5, color: rgb(0.86, 0.9, 0.87) });
  const GAP = 22;
  const totalW = parts.reduce((a, p, i) => a + textWidth(p, partOpts(i)), 0) + GAP * (parts.length - 1);
  let fx = (PAGE_W - totalW) / 2;
  parts.forEach((p, i) => {
    if (i > 0) page.drawCircle({ x: fx - GAP / 2, y: FOOTER_H / 2, size: 1.3, color: GREEN });
    fx += line(page, p, fx, FOOTER_H / 2 - 3, partOpts(i)) + GAP;
  });

  return pdf.save();
}
