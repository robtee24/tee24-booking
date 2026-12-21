import { describe, expect, it } from "vitest";
import { courseLine, courseWithDesigner, hasGroupTees, kioskWeekCourse, teeGroupRules, teeLabel, weekTees } from "./course";

describe("week course labels", () => {
  it("tee with yardage", () => {
    expect(teeLabel({ teeName: "Yellow", teeYards: 5753 })).toBe("Yellow tees · 5,753 yds");
    expect(teeLabel({ teeName: "Blue", teeYards: null })).toBe("Blue tees");
    expect(teeLabel({ teeName: null, teeYards: 6000 })).toBeNull();
    expect(teeLabel({ teeName: "  ", teeYards: null })).toBeNull();
  });
  it("course with who built it", () => {
    expect(courseWithDesigner({ courseName: "Oakmont CC", courseDesigner: "Adamtc4" })).toBe("Oakmont CC (by Adamtc4)");
    expect(courseWithDesigner({ courseName: "A.L. Gustin Golf Course", courseDesigner: null })).toBe("A.L. Gustin Golf Course");
    expect(courseWithDesigner({ courseName: null, courseDesigner: "Dev" })).toBeNull();
  });
  it("one line for texts and older kiosks", () => {
    expect(courseLine({ courseName: "Oakmont CC", courseDesigner: "Adamtc4", teeName: "Green", teeYards: 6947 })).toBe("Oakmont CC (by Adamtc4) · Green tees · 6,947 yds");
    expect(courseLine({ courseName: "The Glades GC", courseDesigner: "Dev", teeName: null, teeYards: null })).toBe("The Glades GC (by Dev)");
    expect(courseLine({ courseName: "The Glades GC", courseDesigner: "Dev", teeName: null, teeYards: null }, { teeTba: true })).toBe("The Glades GC (by Dev) · tees to be announced");
    expect(courseLine({ courseName: null })).toBeNull();
  });
});

describe("a week with a regular, a senior and a women's tee", () => {
  const oakmont = { courseName: "Oakmont CC", courseDesigner: "Adamtc4", teeName: "Green", teeYards: 6947, seniorTeeName: "White", seniorTeeYards: 6148, womenTeeName: "Red", womenTeeYards: 5595 };
  const oneTee = { courseName: "Oakmont CC", courseDesigner: "Adamtc4", teeName: "Green", teeYards: 6947 };

  it("lists the tees, regular first", () => {
    expect(weekTees(oakmont)).toEqual([
      { group: "REGULAR", label: "Regular", tee: "Green", yards: 6947 },
      { group: "SENIOR", label: "Senior", tee: "White", yards: 6148 },
      { group: "WOMEN", label: "Women", tee: "Red", yards: 5595 },
    ]);
    expect(weekTees(oneTee)).toEqual([{ group: "REGULAR", label: "Regular", tee: "Green", yards: 6947 }]);
    expect(weekTees({ teeName: null, seniorTeeName: " ", womenTeeName: "" })).toEqual([]);
  });

  it("writes all three on one line", () => {
    expect(teeLabel(oakmont)).toBe("Regular Green 6,947 yds · Senior White 6,148 yds · Women Red 5,595 yds");
    expect(courseLine(oakmont)).toBe("Oakmont CC (by Adamtc4) · Regular Green 6,947 yds · Senior White 6,148 yds · Women Red 5,595 yds");
  });

  it("leaves out a group that has no tee of its own, and a missing yardage", () => {
    expect(teeLabel({ teeName: "Blue", teeYards: 6505, womenTeeName: "Red", womenTeeYards: null })).toBe("Regular Blue 6,505 yds · Women Red");
    expect(hasGroupTees({ teeName: "Blue", womenTeeName: "Red" })).toBe(true);
    expect(hasGroupTees(oneTee)).toBe(false);
  });

  it("keeps the one-tee wording when there is only the regular tee", () => {
    expect(teeLabel(oneTee)).toBe("Green tees · 6,947 yds");
  });

  it("says who plays which tee", () => {
    expect(teeGroupRules(55)).toEqual([
      { label: "Regular", maxAge: 54, tee: "men under 55" },
      { label: "Senior", maxAge: null, tee: "men 55 and over" },
      { label: "Women", maxAge: null, tee: "all women" },
    ]);
  });

  it("puts the tees on the kiosk's 'Course by' line", () => {
    expect(kioskWeekCourse(oakmont)).toEqual({ courseName: "Oakmont CC", courseDesigner: "Adamtc4 · Tees: Regular Green 6,947 yds · Senior White 6,148 yds · Women Red 5,595 yds" });
    // A week of the same league that only has the regular tee still shows it.
    expect(kioskWeekCourse(oneTee)).toEqual({ courseName: "Oakmont CC", courseDesigner: "Adamtc4 · Green tees · 6,947 yds" });
    // Nobody named as the builder: the kiosk prints "Course by …", so the tees go on the course name.
    expect(kioskWeekCourse({ ...oakmont, courseDesigner: null })).toEqual({ courseName: "Oakmont CC · Tees: Regular Green 6,947 yds · Senior White 6,148 yds · Women Red 5,595 yds", courseDesigner: null });
    expect(kioskWeekCourse({ courseName: "The Glades GC", courseDesigner: "Dev" })).toEqual({ courseName: "The Glades GC", courseDesigner: "Dev" });
  });
});
