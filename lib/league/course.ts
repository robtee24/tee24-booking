/**
 * How a league week's course is written out. Each week names one GSPro course
 * (and who built it, since several versions of a course can exist) and one tee
 * that everybody plays.
 */
export type WeekCourse = { courseName: string | null; courseDesigner?: string | null; teeName?: string | null; teeYards?: number | null };

const yards = (n: number) => `${n.toLocaleString("en-US")} yds`;

/** "Yellow tees · 5,753 yds", or null when the tee has not been announced. */
export function teeLabel(w: Pick<WeekCourse, "teeName" | "teeYards">): string | null {
  const tee = w.teeName?.trim();
  if (!tee) return null;
  return `${tee} tees${w.teeYards ? ` · ${yards(w.teeYards)}` : ""}`;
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
