"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight } from "lucide-react";

/**
 * Picks the month the Month page shows. Writes `?month=YYYY-MM` to the URL and
 * drops it again for the current month, so a page left open rolls over on the 1st.
 */
export function MonthPicker({ month, thisMonth, prev, next, basePath, options }: { month: string; thisMonth: string; prev: string; next: string | null; basePath: string; options: Array<{ value: string; label: string }> }) {
  const router = useRouter();
  const href = (m: string) => (m === thisMonth ? basePath : `${basePath}?month=${m}`);
  const arrow = "inline-flex h-9 w-9 items-center justify-center rounded-apple-sm border border-apple-border bg-white text-apple-text-secondary transition-colors hover:text-apple-text focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30";

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Link href={href(prev)} scroll={false} aria-label="Previous month" className={arrow}>
        <ChevronLeft className="h-4 w-4" />
      </Link>
      <select
        aria-label="Month to show"
        value={month}
        onChange={(e) => router.push(href(e.target.value), { scroll: false })}
        className="h-9 rounded-apple-sm border border-apple-border bg-white px-3 text-apple-sm text-apple-text focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30"
      >
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {next ? (
        <Link href={href(next)} scroll={false} aria-label="Next month" className={arrow}>
          <ChevronRight className="h-4 w-4" />
        </Link>
      ) : (
        <span aria-hidden className={`${arrow} cursor-not-allowed opacity-40 hover:text-apple-text-secondary`}>
          <ChevronRight className="h-4 w-4" />
        </span>
      )}
      {month !== thisMonth && (
        <Link href={basePath} scroll={false} className="inline-flex h-9 items-center rounded-apple-sm border border-apple-border bg-white px-3 text-apple-sm font-medium text-apple-blue hover:bg-apple-fill-secondary focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30">
          This month
        </Link>
      )}
    </div>
  );
}
