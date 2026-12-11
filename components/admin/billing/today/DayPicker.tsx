"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";

/**
 * Picks the day the Today page shows. Writes `?date=YYYY-MM-DD` to the URL and
 * drops it again for today, so a page left open always rolls over at midnight.
 */
export function DayPicker({ day, today, prev, next, basePath, params = {} }: { day: string; today: string; prev: string; next: string | null; basePath: string; params?: Record<string, string> }) {
  const router = useRouter();
  const href = (d: string) => {
    const q = new URLSearchParams(params);
    if (d !== today) q.set("date", d);
    const s = q.toString();
    return s ? `${basePath}?${s}` : basePath;
  };
  const arrow = "inline-flex h-9 w-9 items-center justify-center rounded-apple-sm border border-apple-border bg-white text-apple-text-secondary transition-colors hover:text-apple-text focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30";

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Link href={href(prev)} scroll={false} aria-label="Previous day" className={arrow}>
        <ChevronLeft className="h-4 w-4" />
      </Link>
      <input
        type="date"
        aria-label="Day to show"
        value={day}
        max={today}
        onChange={(e) => {
          const v = e.target.value;
          if (/^\d{4}-\d{2}-\d{2}$/.test(v) && v <= today) router.push(href(v), { scroll: false });
        }}
        className="h-9 rounded-apple-sm border border-apple-border bg-white px-3 text-apple-sm tabular-nums text-apple-text focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30"
      />
      {next ? (
        <Link href={href(next)} scroll={false} aria-label="Next day" className={arrow}>
          <ChevronRight className="h-4 w-4" />
        </Link>
      ) : (
        <span aria-hidden className={`${arrow} cursor-not-allowed opacity-40 hover:text-apple-text-secondary`}>
          <ChevronRight className="h-4 w-4" />
        </span>
      )}
      {day !== today && (
        <Link href={href(today)} scroll={false} className="inline-flex h-9 items-center rounded-apple-sm border border-apple-border bg-white px-3 text-apple-sm font-medium text-apple-blue hover:bg-apple-fill-secondary focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30">
          Today
        </Link>
      )}
    </div>
  );
}
