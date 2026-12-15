import { describe, expect, it } from "vitest";
import { courseLine, courseWithDesigner, teeLabel } from "./course";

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
