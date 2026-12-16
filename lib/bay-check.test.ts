import { describe, expect, it } from "vitest";
import { bayCheckNotices, bayCheckTextDueAt, dirtyText, greetingName, hasProblem, leftBehindText, parseBayCheck, surveyFlags, wordList } from "./bay-check";

const ALL_GOOD = { clean: true, leftBehind: false, workingOrder: true };

describe("parseBayCheck", () => {
  it("needs a yes or no to all three questions", () => {
    expect(parseBayCheck(null)).toBeNull();
    expect(parseBayCheck("yes")).toBeNull();
    expect(parseBayCheck({ clean: true, leftBehind: false })).toBeNull();
    expect(parseBayCheck({ clean: "yes", leftBehind: false, workingOrder: true })).toBeNull();
    expect(parseBayCheck(ALL_GOOD)).toEqual({ clean: true, dirtyItems: [], leftBehind: false, leftItems: [], leftOther: null, workingOrder: true, brokenItems: [] });
  });
  it("keeps what was ticked, in the order of the list, and drops anything it does not know", () => {
    const a = parseBayCheck({
      clean: false, dirtyItems: ["dirt", "CANS", "CANS", "confetti", "TRASH"],
      leftBehind: true, leftItems: ["OTHER", "CLUBS"], leftOther: "  a blue   water bottle ",
      workingOrder: false, brokenItems: ["SCREEN", "PROJECTOR", 7],
    });
    expect(a).toEqual({
      clean: false, dirtyItems: ["TRASH", "CANS", "DIRT"],
      leftBehind: true, leftItems: ["CLUBS", "OTHER"], leftOther: "a blue water bottle",
      workingOrder: false, brokenItems: ["PROJECTOR", "SCREEN"],
    });
  });
  it("keeps no details for an answer that reports no problem", () => {
    const a = parseBayCheck({ ...ALL_GOOD, dirtyItems: ["TRASH"], leftItems: ["CLUBS"], leftOther: "x", brokenItems: ["SCREEN"] });
    expect(a).toMatchObject({ dirtyItems: [], leftItems: [], leftOther: null, brokenItems: [] });
  });
  it("keeps the typed description only when Other is ticked, and not more than 200 characters of it", () => {
    expect(parseBayCheck({ ...ALL_GOOD, leftBehind: true, leftItems: ["CLUBS"], leftOther: "a putter" })!.leftOther).toBeNull();
    expect(parseBayCheck({ ...ALL_GOOD, leftBehind: true, leftItems: ["OTHER"], leftOther: "x".repeat(500) })!.leftOther).toHaveLength(200);
    expect(parseBayCheck({ ...ALL_GOOD, leftBehind: true, leftItems: ["OTHER"], leftOther: "   " })!.leftOther).toBeNull();
  });
  it("takes a no with nothing ticked", () => {
    expect(parseBayCheck({ clean: false, leftBehind: false, workingOrder: true })).toMatchObject({ clean: false, dirtyItems: [] });
  });
});

describe("hasProblem", () => {
  it("is any answer that is not the good one", () => {
    expect(hasProblem(parseBayCheck(ALL_GOOD)!)).toBe(false);
    expect(hasProblem(parseBayCheck({ ...ALL_GOOD, clean: false })!)).toBe(true);
    expect(hasProblem(parseBayCheck({ ...ALL_GOOD, leftBehind: true })!)).toBe(true);
    expect(hasProblem(parseBayCheck({ ...ALL_GOOD, workingOrder: false })!)).toBe(true);
  });
});

describe("the text about a dirty bay", () => {
  it("reads the way it was asked for", () => {
    expect(dirtyText({ firstName: "Pat", bayNumber: 4, items: ["TRASH", "CANS", "NICOTINE_POUCHES", "BROKEN_TEES"] })).toBe(
      "Hi Pat, Rob from Tee24 here. The group that came to bay 4 after you reported it was dirty. In the future, can you help us keep Tee24 clean by picking up any trash, cans, nicotine pouches and broken tees? Thanks.",
    );
    expect(dirtyText({ firstName: "Pat", bayNumber: 12, items: ["CANS"] })).toContain("by picking up any cans? Thanks.");
    expect(dirtyText({ firstName: "Pat", bayNumber: 12, items: ["TRASH", "BROKEN_TEES"] })).toContain("by picking up any trash and broken tees? Thanks.");
  });
  it("only names trash, cans, nicotine pouches and broken tees", () => {
    const text = dirtyText({ firstName: "Pat", bayNumber: 4, items: ["CANS", "DIRT", "OTHER"] })!;
    expect(text).toContain("picking up any cans?");
    expect(text.split("picking up any")[1]).not.toMatch(/dirt|other/i);
  });
  it("is not sent when only dirt or other was ticked, or nothing was", () => {
    expect(dirtyText({ firstName: "Pat", bayNumber: 4, items: ["DIRT", "OTHER"] })).toBeNull();
    expect(dirtyText({ firstName: "Pat", bayNumber: 4, items: [] })).toBeNull();
  });
  it("does not greet a walk-in placeholder or a missing name by name", () => {
    expect(greetingName("Walk-in")).toBe("there");
    expect(greetingName("")).toBe("there");
    expect(greetingName(null)).toBe("there");
    expect(greetingName(" Mary Ann ")).toBe("Mary");
    expect(dirtyText({ firstName: "Walk-in", bayNumber: 4, items: ["CANS"] })).toMatch(/^Hi there, Rob from Tee24 here\./);
  });
});

describe("the text about something left behind", () => {
  it("says what was left", () => {
    expect(leftBehindText({ firstName: "Pat", bayNumber: 7, items: ["CLUBS", "HEADPHONES"] })).toBe(
      "Hi Pat, Rob from Tee24 here. The group that came to bay 7 after you let us know clubs and headphones were left behind. If that is yours, reply to this text and we will help you get it back.",
    );
    expect(leftBehindText({ firstName: "Pat", bayNumber: 7, items: ["CLOTHING"] })).toContain("let us know clothing was left behind.");
    expect(leftBehindText({ firstName: "Pat", bayNumber: 7, items: ["ELECTRONICS"] })).toContain("let us know electronics were left behind.");
  });
  it("never repeats what another customer typed", () => {
    expect(leftBehindText({ firstName: "Pat", bayNumber: 7, items: ["OTHER"] })).toBe(
      "Hi Pat, Rob from Tee24 here. The group that came to bay 7 after you let us know something was left behind. If you are missing anything, reply to this text and we will help you get it back.",
    );
    expect(leftBehindText({ firstName: "Pat", bayNumber: 7, items: ["CLUBS", "OTHER"] })).toContain("let us know clubs and something else were left behind.");
    expect(leftBehindText({ firstName: "Pat", bayNumber: 7, items: [] })).toContain("something was left behind.");
  });
});

describe("wordList", () => {
  it("joins the way a person would", () => {
    expect(wordList([])).toBe("");
    expect(wordList(["cans"])).toBe("cans");
    expect(wordList(["trash", "cans"])).toBe("trash and cans");
    expect(wordList(["trash", "cans", "broken tees"])).toBe("trash, cans and broken tees");
  });
});

describe("when a text to the previous group goes out", () => {
  const tz = "America/New_York"; // EST in December: UTC-5
  const due = (nowISO: string, leftMinutesAgo: number) => {
    const now = new Date(nowISO);
    return bayCheckTextDueAt({ now, previousEnd: new Date(now.getTime() - leftMinutesAgo * 60_000), timeZone: tz }).toISOString();
  };
  it("goes straight away during the day", () => {
    expect(due("2026-12-15T20:10:00Z", 300)).toBe("2026-12-15T20:10:00.000Z"); // 3:10 PM
    expect(due("2026-12-15T14:00:00Z", 600)).toBe("2026-12-15T14:00:00.000Z"); // 9:00 AM
    expect(due("2026-12-16T01:59:00Z", 600)).toBe("2026-12-16T01:59:00.000Z"); // 8:59 PM
  });
  it("waits for 9 AM when the report comes in at night about a group that left hours ago", () => {
    expect(due("2026-12-16T08:07:30Z", 480)).toBe("2026-12-16T14:00:00.000Z"); // 3:07 AM -> 9:00 AM
    expect(due("2026-12-16T02:00:00Z", 120)).toBe("2026-12-16T14:00:00.000Z"); // 9:00 PM -> 9:00 AM next day
    expect(due("2026-12-16T04:45:00Z", 61)).toBe("2026-12-16T14:00:00.000Z"); // 11:45 PM -> 9:00 AM
    expect(due("2026-12-16T13:59:00Z", 400)).toBe("2026-12-16T14:00:00.000Z"); // 8:59 AM -> 9:00 AM
  });
  it("goes straight away at any hour when the group left within the hour", () => {
    expect(due("2026-12-16T08:07:30Z", 10)).toBe("2026-12-16T08:07:30.000Z"); // 3:07 AM, left ten minutes ago
    expect(due("2026-12-16T04:45:00Z", 60)).toBe("2026-12-16T04:45:00.000Z");
  });
  it("uses the club's clock, in summer too", () => {
    // 2:00 AM EDT (UTC-4) in July -> 9:00 AM EDT
    expect(due("2026-07-10T06:00:00Z", 300)).toBe("2026-07-10T13:00:00.000Z");
  });
});

describe("what staff are told", () => {
  const base = { bayNumber: 4, reporter: "Sam R.", when: "3:12 PM", previous: "Pat L.", dirtyTexted: "They were sent a text asking them to pick up after themselves.", leftTexted: "They were sent a text letting them know." };
  it("says nothing when every answer is the good one", () => {
    expect(bayCheckNotices({ ...base, answers: parseBayCheck(ALL_GOOD)! })).toEqual([]);
  });
  it("raises one notification for each problem answer", () => {
    const answers = parseBayCheck({
      clean: false, dirtyItems: ["TRASH", "DIRT"],
      leftBehind: true, leftItems: ["HEADPHONES", "OTHER"], leftOther: "a blue water bottle",
      workingOrder: false, brokenItems: ["PROJECTOR", "HITTING_MAT", "MONITOR"],
    })!;
    const notices = bayCheckNotices({ ...base, answers });
    expect(notices.map((n) => n.kind)).toEqual(["bay.check-dirty", "bay.check-left-behind", "bay.check-not-working"]);
    expect(notices[0]).toMatchObject({
      title: "Bay 4 was reported dirty",
      body: "Sam R. signed in at 3:12 PM and said the bay was not clean: general trash, dirt. The group before was Pat L. They were sent a text asking them to pick up after themselves.",
    });
    expect(notices[1]).toMatchObject({
      title: "Bay 4: something was left behind",
      body: 'Sam R. signed in at 3:12 PM and said something was left behind: headphones, other. They wrote: "a blue water bottle". The group before was Pat L. They were sent a text letting them know.',
    });
    expect(notices[2]).toMatchObject({
      title: "Bay 4: something is not working",
      body: "Sam R. signed in at 3:12 PM and said not everything is in working order: projector, computer monitor, hitting mat.",
    });
  });
  it("says so when nobody could be told", () => {
    const [n] = bayCheckNotices({ ...base, previous: null, dirtyTexted: "No text was sent.", answers: parseBayCheck({ ...ALL_GOOD, clean: false })! });
    expect(n.body).toBe("Sam R. signed in at 3:12 PM and said the bay was not clean. We could not tell who had the bay before. No text was sent.");
  });
});

describe("surveyFlags", () => {
  const good = { clean: true, dirtyItems: [], leftBehind: false, leftItems: [], leftOther: null, workingOrder: true, brokenItems: [] };
  it("flags nothing on a bay in good order", () => {
    expect(surveyFlags(good)).toEqual([]);
  });
  it("flags cleaning, with what was ticked", () => {
    expect(surveyFlags({ ...good, clean: false, dirtyItems: ["TRASH", "CANS", "BROKEN_TEES"] })).toEqual([{ kind: "CLEANING", label: "Cleaning", detail: "General trash, cans and broken tees." }]);
    expect(surveyFlags({ ...good, clean: false })[0].detail).toBe("The bay was not clean. Nothing was ticked.");
  });
  it("flags something left behind, and shows staff what was typed in place of Other", () => {
    expect(surveyFlags({ ...good, leftBehind: true, leftItems: ["CLUBS", "OTHER"], leftOther: "a blue water bottle" })).toEqual([
      { kind: "LEFT_BEHIND", label: "Left behind", detail: "Clubs. They wrote: “a blue water bottle”" },
    ]);
    expect(surveyFlags({ ...good, leftBehind: true, leftItems: ["OTHER"], leftOther: "keys" })[0].detail).toBe("They wrote: “keys”");
    expect(surveyFlags({ ...good, leftBehind: true, leftItems: ["HEADPHONES", "OTHER"], leftOther: null })[0].detail).toBe("Headphones and other.");
    expect(surveyFlags({ ...good, leftBehind: true })[0].detail).toBe("Something was left behind. Nothing was ticked.");
  });
  it("flags damage for anything not in working order", () => {
    expect(surveyFlags({ ...good, workingOrder: false, brokenItems: ["PROJECTOR", "MONITOR"] })).toEqual([{ kind: "DAMAGE", label: "Damage", detail: "Projector and computer monitor." }]);
  });
  it("flags each problem on one survey, in the order of the questions", () => {
    expect(surveyFlags({ clean: false, dirtyItems: ["DIRT"], leftBehind: true, leftItems: ["CLOTHING"], leftOther: null, workingOrder: false, brokenItems: ["SCREEN"] }).map((f) => f.kind)).toEqual(["CLEANING", "LEFT_BEHIND", "DAMAGE"]);
  });
  it("shows a value it does not know as it was stored", () => {
    expect(surveyFlags({ ...good, workingOrder: false, brokenItems: ["SPEAKERS"] })[0].detail).toBe("SPEAKERS.");
  });
});
