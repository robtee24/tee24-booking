import { describe, expect, it } from "vitest";
import { MAX_EVIDENCE_IMAGE_BYTES, parseViolationEvidence, rowBox, storedViolationEvidence } from "./guest-violation-evidence";

const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(400, 7)]);
const rows = [
  { text: "Rob G  E  152 yds", x: 30, y: 40, w: 300, h: 28 },
  { text: "Sam T  +1  148 yds", x: 30, y: 100, w: 300, h: 28 },
  { text: "Lee P  E  160 yds", x: 30, y: 160, w: 300, h: 28 },
];
const sent = (over: Record<string, unknown> = {}) => ({ at: "2026-12-14T15:00:00.000Z", w: 1920, h: 1200, playerCount: 3, rows, image: { mime: "image/jpeg", base64: jpeg.toString("base64") }, ...over });

describe("parseViolationEvidence", () => {
  it("keeps the picture and the rows the kiosk counted", () => {
    const p = parseViolationEvidence(sent());
    expect(p?.image).toMatchObject({ mimeType: "image/jpeg" });
    expect(p?.image?.data.equals(jpeg)).toBe(true);
    expect(p?.evidence).toEqual({ at: "2026-12-14T15:00:00.000Z", w: 1920, h: 1200, playerCount: 3, rows, error: null });
  });

  it("takes the picture's type from the picture, not from what the kiosk calls it", () => {
    expect(parseViolationEvidence(sent({ image: { mime: "image/jpeg", base64: png.toString("base64") } }))?.image?.mimeType).toBe("image/png");
  });

  it("drops something that is not a picture, and says so", () => {
    const p = parseViolationEvidence(sent({ image: { mime: "image/jpeg", base64: Buffer.from("<script>alert(1)</script>").toString("base64") } }));
    expect(p?.image).toBeNull();
    expect(p?.evidence.error).toBe("the screenshot was not a picture");
    expect(p?.evidence.rows).toHaveLength(3);
  });

  it("drops a picture that is too large", () => {
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(MAX_EVIDENCE_IMAGE_BYTES)]);
    const p = parseViolationEvidence(sent({ image: { mime: "image/jpeg", base64: big.toString("base64") } }));
    expect(p?.image).toBeNull();
    expect(p?.evidence.error).toBe("the screenshot was too large to keep");
  });

  it("keeps the kiosk's reason when it could not take a picture", () => {
    const p = parseViolationEvidence(sent({ image: null, error: "capture failed" }));
    expect(p).toMatchObject({ image: null, evidence: { error: "capture failed", playerCount: 3 } });
  });

  it("bounds every number and cuts every string", () => {
    const p = parseViolationEvidence(sent({ w: 1e9, h: -5, playerCount: 400, rows: [{ text: "x".repeat(500) + "\u0007", x: "12", y: NaN, w: 1e12, h: 3.6 }, "junk", null] }));
    expect(p?.evidence).toMatchObject({ w: 20000, h: 0, playerCount: 16 });
    expect(p?.evidence.rows).toEqual([{ text: "x".repeat(80), x: 12, y: 0, w: 20000, h: 4 }]);
  });

  it("keeps no more than 16 rows", () => {
    expect(parseViolationEvidence(sent({ rows: Array.from({ length: 60 }, () => rows[0]) }))?.evidence.rows).toHaveLength(16);
  });

  it("is nothing when a kiosk sends nothing usable (kiosks up to 1.5.5 send none)", () => {
    for (const raw of [undefined, null, "x", 3, [], {}, { rows: [] }, { image: { base64: "" } }]) expect(parseViolationEvidence(raw)).toBeNull();
  });
});

describe("storedViolationEvidence", () => {
  it("reads back what was stored, picture or not", () => {
    const stored = parseViolationEvidence(sent({ rows: [] }))!.evidence;
    expect(storedViolationEvidence(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
    expect(storedViolationEvidence(null)).toBeNull();
  });
});

describe("rowBox", () => {
  it("places a counted row on the picture as percentages", () => {
    expect(rowBox({ text: "", x: 192, y: 120, w: 384, h: 60 }, 1920, 1200)).toEqual({ left: 10, top: 10, width: 20, height: 5 });
  });

  it("stays inside the picture", () => {
    expect(rowBox({ text: "", x: 1800, y: 1190, w: 500, h: 50 }, 1920, 1200)).toMatchObject({ width: 6.25, height: expect.closeTo(0.83, 1) });
  });

  it("has no answer without a screen size", () => {
    expect(rowBox(rows[0], 0, 0)).toBeNull();
  });
});
