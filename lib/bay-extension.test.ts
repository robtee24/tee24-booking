import { describe, expect, it } from "vitest";
import { extensionMinutes, extensionOfferDue, extensionOptions, extensionPromptAt, extensionStillOpen } from "./bay-extension";

const END = new Date("2026-12-15T20:00:00Z");
const at = (min: number) => new Date(END.getTime() + min * 60_000);

describe("extensionMinutes", () => {
  it("offers 15 minute steps up to three hours when nothing follows", () => {
    const m = extensionMinutes(END, [null]);
    expect(m[0]).toBe(15);
    expect(m[m.length - 1]).toBe(180);
    expect(m).toHaveLength(12);
    expect(m.every((x) => x % 15 === 0)).toBe(true);
  });
  it("stops at the next reservation on the bay", () => {
    expect(extensionMinutes(END, [at(60)])).toEqual([15, 30, 45, 60]);
  });
  it("runs right up to the next reservation when the room is not a whole number of steps", () => {
    expect(extensionMinutes(END, [at(50)])).toEqual([15, 30, 45, 50]);
    expect(extensionMinutes(END, [at(20)])).toEqual([15, 20]);
  });
  it("offers nothing when a reservation follows straight away, or too soon to be worth adding", () => {
    expect(extensionMinutes(END, [END])).toEqual([]);
    expect(extensionMinutes(END, [at(14)])).toEqual([]);
    expect(extensionMinutes(END, [at(-5)])).toEqual([]);
  });
  it("takes the nearest of the things it cannot run into", () => {
    // The bay is free for two hours, but they have another bay reserved in 30 minutes.
    expect(extensionMinutes(END, [at(120), at(30)])).toEqual([15, 30]);
    expect(extensionMinutes(END, [undefined, at(45), null])).toEqual([15, 30, 45]);
  });
  it("is not held to the three hour reservation limit: three hours can be added to any reservation", () => {
    // A reservation that is already three hours long can still add three more.
    expect(extensionMinutes(END, [])).toContain(180);
    expect(extensionMinutes(END, [at(600)])).toHaveLength(12);
  });
});

describe("extensionOptions", () => {
  it("gives the new end time of each choice", () => {
    expect(extensionOptions(END, [at(30)])).toEqual([
      { minutes: 15, end: "2026-12-15T20:15:00.000Z" },
      { minutes: 30, end: "2026-12-15T20:30:00.000Z" },
    ]);
  });
});

describe("when the kiosk asks", () => {
  const booking = { start: at(-60), end: END };
  it("asks five minutes before the end", () => {
    expect(extensionPromptAt(END).toISOString()).toBe("2026-12-15T19:55:00.000Z");
  });
  it("sends the offer shortly before the question is due, until the reservation ends", () => {
    expect(extensionOfferDue(booking, at(-30))).toBe(false);
    expect(extensionOfferDue(booking, at(-8))).toBe(false);
    expect(extensionOfferDue(booking, at(-7))).toBe(true);
    expect(extensionOfferDue(booking, at(-5))).toBe(true);
    expect(extensionOfferDue(booking, at(-1))).toBe(true);
    expect(extensionOfferDue(booking, END)).toBe(false);
  });
  it("sends no offer for a reservation that has not started", () => {
    expect(extensionOfferDue({ start: at(10), end: at(13) }, at(8))).toBe(false);
  });
  it("still takes an answer that arrives a moment after the end", () => {
    expect(extensionStillOpen(booking, at(-1))).toBe(true);
    expect(extensionStillOpen(booking, new Date(END.getTime() + 30_000))).toBe(true);
    expect(extensionStillOpen(booking, at(2))).toBe(false);
    expect(extensionStillOpen({ start: at(10), end: at(70) }, END)).toBe(false);
  });
});
