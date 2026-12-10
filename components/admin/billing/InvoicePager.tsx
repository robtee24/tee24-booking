"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

/**
 * "1–100 of 5,212 · Previous / Next" under the Payments table. The page number
 * lives in the URL (`?page=`) next to the filters, so the server page re-queries.
 */
export function InvoicePager({ page, pageSize, total }: { page: number; pageSize: number; total: number }) {
  const pathname = usePathname();
  const sp = useSearchParams();
  if (total === 0) return null;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const href = (p: number) => {
    const next = new URLSearchParams(sp.toString());
    if (p <= 1) next.delete("page");
    else next.set("page", String(p));
    const qs = next.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);
  const btn = "inline-flex h-8 items-center rounded-apple border border-apple-border bg-white px-3 text-apple-xs font-medium text-apple-text hover:bg-apple-fill-secondary";
  const off = "inline-flex h-8 cursor-not-allowed items-center rounded-apple border border-apple-border bg-white px-3 text-apple-xs font-medium text-apple-text-tertiary opacity-60";
  return (
    <div className="flex flex-col gap-2 text-apple-xs text-apple-text-secondary sm:flex-row sm:items-center sm:justify-between">
      <span>
        {first.toLocaleString()}–{last.toLocaleString()} of {total.toLocaleString()}
      </span>
      {pages > 1 && (
        <nav className="flex items-center gap-2" aria-label="Pages">
          {page > 1 ? <Link href={href(page - 1)} className={btn}>Previous</Link> : <span className={off} aria-disabled="true">Previous</span>}
          <span>Page {page} / {pages}</span>
          {page < pages ? <Link href={href(page + 1)} className={btn}>Next</Link> : <span className={off} aria-disabled="true">Next</span>}
        </nav>
      )}
    </div>
  );
}
