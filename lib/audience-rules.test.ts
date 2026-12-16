import { describe, expect, it } from "vitest";
import { ageBand, ageFromDob, cancelBucket, describeRules, isLegacyLeagueLine, judge, normalizeRules, normalizeState } from "./audience-rules";

const now = new Date("2026-12-16T15:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

describe("home state", () => {
  it("reads the state however it was typed on the address", () => {
    expect(["KY", "ky", " Ky ", "Kentucky", "KENTUCKY", "IN.", "indiana", "North Carolina", "Ohio"].map(normalizeState)).toEqual(["KY", "KY", "KY", "KY", "KY", "IN", "IN", "NC", "OH"]);
  });

  it("treats blanks and anything that is not a US state as not on file", () => {
    expect(["", null, undefined, "KYI", "WIS", "ON", "UK", "LN", "47129"].map(normalizeState)).toEqual(Array(9).fill(null));
  });
});

describe("age", () => {
  it("counts whole years, turning a year older on the birthday", () => {
    expect(ageFromDob("2008-12-17T00:00:00Z", now)).toBe(17);
    expect(ageFromDob("2008-12-16T00:00:00Z", now)).toBe(18);
    expect(ageFromDob(new Date("1960-01-01T00:00:00Z"), now)).toBe(66);
  });

  it("has no age for a missing or impossible birth date", () => {
    expect([null, undefined, "not a date", "2030-01-01T00:00:00Z", "1900-01-01T00:00:00Z"].map((d) => ageFromDob(d, now))).toEqual([null, null, null, null, null]);
  });

  it("files each age in one group", () => {
    expect([0, 17, 18, 24, 25, 34, 35, 44, 45, 54, 55, 64, 65, 99, null].map(ageBand)).toEqual(["U18", "U18", "A18_24", "A18_24", "A25_34", "A25_34", "A35_44", "A35_44", "A45_54", "A45_54", "A55_64", "A55_64", "A65_PLUS", "A65_PLUS", "UNKNOWN"]);
  });
});

describe("how long ago they cancelled", () => {
  it("files each cancellation in one group, with the edges on the earlier group", () => {
    expect([0, 30, 31, 90, 91, 180, 181, 365, 366, 730, 731, 2000].map((d) => cancelBucket(daysAgo(d), now))).toEqual(["D30", "D30", "M1_3", "M1_3", "M3_6", "M3_6", "M6_12", "M6_12", "Y1_2", "Y1_2", "Y2_PLUS", "Y2_PLUS"]);
  });

  it("handles a missing date and a cancellation dated ahead", () => {
    expect(cancelBucket(null, now)).toBe("UNKNOWN");
    expect(cancelBucket("nonsense", now)).toBe("UNKNOWN");
    expect(cancelBucket(daysAgo(-10), now)).toBe("D30");
  });
});

describe("league fees from before leagues were in the app", () => {
  it("recognises last winter's fee lines and nothing the app writes", () => {
    expect(isLegacyLeagueLine("Winter League Prize Eligibility")).toBe(true);
    expect(isLegacyLeagueLine("Louisiville League Eligibility")).toBe(true);
    expect(isLegacyLeagueLine("League entry · Week 3")).toBe(false);
    expect(isLegacyLeagueLine("League winnings returned · left early")).toBe(false);
    expect(isLegacyLeagueLine("The Tin Cup — first month")).toBe(false);
  });
});

describe("normalizeRules", () => {
  it("keeps well-formed rules and drops everything else", () => {
    expect(
      normalizeRules({
        cancelled: { mode: "ONLY", values: ["D30", "D30", "NEXT_WEEK"] },
        state: { mode: "EXCEPT", values: ["KY", "ky", "ZZ", "UNKNOWN", 7] },
        age: { mode: "SOMETIMES", values: ["U18"] },
        league: { mode: "ONLY", values: ["league1", "", "x".repeat(65)] },
        gender: { mode: "ONLY", values: ["F"] },
      }),
    ).toEqual({ cancelled: { mode: "ONLY", values: ["D30"] }, state: { mode: "EXCEPT", values: ["KY", "UNKNOWN"] }, league: { mode: "ONLY", values: ["league1"] } });
  });

  it("treats a rule with nothing picked, or no rules at all, as no narrowing", () => {
    expect(normalizeRules({ state: { mode: "ONLY", values: [] }, age: { mode: "EXCEPT", values: ["NOPE"] } })).toEqual({});
    expect([null, undefined, "rules", 4, []].map(normalizeRules)).toEqual([{}, {}, {}, {}, {}]);
  });
});

describe("judge", () => {
  const facts = { isCancelled: false, cancelledAt: null, state: "KY", age: 40, leagues: [] as string[] };

  it("tells left out on purpose apart from simply not included", () => {
    expect(judge(facts, {}, now)).toBe("KEEP");
    expect(judge(facts, { state: { mode: "ONLY", values: ["IN"] } }, now)).toBe("NOT_INCLUDED");
    expect(judge(facts, { state: { mode: "EXCEPT", values: ["KY"] } }, now)).toBe("LEFT_OUT");
    expect(judge(facts, { state: { mode: "ONLY", values: ["IN"] }, age: { mode: "EXCEPT", values: ["A35_44"] } }, now)).toBe("LEFT_OUT");
  });

  it("does not apply the cancellation rule to someone who has not cancelled", () => {
    expect(judge(facts, { cancelled: { mode: "ONLY", values: ["D30"] } }, now)).toBe("KEEP");
    expect(judge({ ...facts, isCancelled: true, cancelledAt: daysAgo(400) }, { cancelled: { mode: "ONLY", values: ["D30"] } }, now)).toBe("NOT_INCLUDED");
    expect(judge({ ...facts, isCancelled: true, cancelledAt: null }, { cancelled: { mode: "ONLY", values: ["UNKNOWN"] } }, now)).toBe("KEEP");
  });
});

describe("describeRules", () => {
  it("says each rule in plain words, in a steady order", () => {
    expect(
      describeRules(
        { league: { mode: "EXCEPT", values: ["league1"] }, age: { mode: "ONLY", values: ["A25_34", "A18_24"] }, state: { mode: "ONLY", values: ["UNKNOWN", "KY", "IN"] }, cancelled: { mode: "EXCEPT", values: ["Y2_PLUS", "D30"] } },
        (k) => (k === "league1" ? "Tee24 Winter League" : k),
      ),
    ).toEqual([
      "Cancelled members, except if they cancelled: last 30 days, over 2 years ago",
      "Only home state: IN, KY, not on file",
      "Only ages: 18 to 24, 25 to 34",
      "Leaving out people who were in: Tee24 Winter League",
    ]);
    expect(describeRules({})).toEqual([]);
  });
});
