/**
 * How a league week's course is written out. Each week names one GSPro course
 * (and who built it, since several versions of a course can exist) and its
 * tees: the regular tee, and optionally a senior tee and a women's tee. A week
 * with only the regular tee is played from that tee by everybody.
 */
export type WeekCourse = {
  courseName: string | null;
  courseDesigner?: string | null;
  teeName?: string | null;
  teeYards?: number | null;
  seniorTeeName?: string | null;
  seniorTeeYards?: number | null;
  womenTeeName?: string | null;
  womenTeeYards?: number | null;
};
type WeekTeeFields = Pick<WeekCourse, "teeName" | "teeYards" | "seniorTeeName" | "seniorTeeYards" | "womenTeeName" | "womenTeeYards">;

export type TeeGroup = "REGULAR" | "SENIOR" | "WOMEN";
/** One group's tee for a week: { group: "SENIOR", label: "Senior", tee: "White", yards: 6148 }. */
export type WeekTee = { group: TeeGroup; label: string; tee: string; yards: number | null };

const yards = (n: number) => `${n.toLocaleString("en-US")} yds`;

/** True when the week has its own senior or women's tee. */
export function hasGroupTees(w: WeekTeeFields): boolean {
  return !!w.seniorTeeName?.trim() || !!w.womenTeeName?.trim();
}

/** The week's tees, regular first. A group without a tee of its own is left out (it plays the regular tee). */
export function weekTees(w: WeekTeeFields): WeekTee[] {
  const out: WeekTee[] = [];
  const add = (group: TeeGroup, label: string, name: string | null | undefined, y: number | null | undefined) => {
    const tee = name?.trim();
    if (tee) out.push({ group, label, tee, yards: y ?? null });
  };
  add("REGULAR", "Regular", w.teeName, w.teeYards);
  add("SENIOR", "Senior", w.seniorTeeName, w.seniorTeeYards);
  add("WOMEN", "Women", w.womenTeeName, w.womenTeeYards);
  return out;
}

/**
 * "Yellow tees · 5,753 yds" when the week has one tee for everybody,
 * "Regular Green 6,947 yds · Senior White 6,148 yds · Women Red 5,595 yds" when it has tees by group,
 * null when no tee has been announced.
 */
export function teeLabel(w: WeekTeeFields): string | null {
  if (hasGroupTees(w)) return weekTees(w).map((t) => `${t.label} ${t.tee}${t.yards ? ` ${yards(t.yards)}` : ""}`).join(" · ");
  const tee = w.teeName?.trim();
  if (!tee) return null;
  return `${tee} tees${w.teeYards ? ` · ${yards(w.teeYards)}` : ""}`;
}

/**
 * Who plays which tee, in words, for a league whose weeks have tees by group.
 * Honor system: nothing on the scorecard is checked against it.
 */
export function teeGroupRules(seniorAge: number): { label: string; maxAge: number | null; tee: string }[] {
  return [
    { label: "Regular", maxAge: seniorAge - 1, tee: `men under ${seniorAge}` },
    { label: "Senior", maxAge: null, tee: `men ${seniorAge} and over` },
    { label: "Women", maxAge: null, tee: "all women" },
  ];
}

/** "Oakmont CC (by Adamtc4)". */
export function courseWithDesigner(w: Pick<WeekCourse, "courseName" | "courseDesigner">): string | null {
  const name = w.courseName?.trim();
  if (!name) return null;
  const by = w.courseDesigner?.trim();
  return by ? `${name} (by ${by})` : name;
}

/** "Oakmont CC (by Adamtc4) · Green tees · 6,947 yds"; tee left off (or "tees to be announced") when unknown. */
export function courseLine(w: WeekCourse, opts: { teeTba?: boolean } = {}): string | null {
  const course = courseWithDesigner(w);
  if (!course) return null;
  const tee = teeLabel(w) ?? (opts.teeTba ? "tees to be announced" : null);
  return tee ? `${course} · ${tee}` : course;
}

/**
 * What a bay kiosk is sent for a week of a league with tees by group. Kiosks up
 * to 1.5.9 know one tee per week and say "Everyone plays the same tee" next to
 * it, so for them the tee fields are left empty and the tees ride on the
 * "Course by …" line of the week banner instead (or on the course name when
 * nobody is named as the builder):
 * "Course by Adamtc4 · Tees: Regular Green 6,947 yds · Senior White 6,148 yds · Women Red 5,595 yds".
 */
export function kioskWeekCourse(w: WeekCourse): { courseName: string | null; courseDesigner: string | null } {
  const name = w.courseName?.trim() || null;
  const by = w.courseDesigner?.trim() || null;
  const label = teeLabel(w);
  if (!label) return { courseName: name, courseDesigner: by };
  const tees = hasGroupTees(w) ? `Tees: ${label}` : label;
  if (by) return { courseName: name, courseDesigner: `${by} · ${tees}` };
  return { courseName: name ? `${name} · ${tees}` : null, courseDesigner: null };
}
