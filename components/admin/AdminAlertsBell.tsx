"use client";

/**
 * The bell in the header: how much is waiting under Notifications, from any
 * page (on a phone the menu itself is tucked away). It opens the same four
 * pages the menu lists under Notifications, each with its own count, so the
 * number on the bell always adds up to something you can see.
 */
import Link from "next/link";
import React from "react";
import { Bell } from "lucide-react";
import { ORG_NAV, isPathActive } from "@/lib/admin/routes";
import { AlertCount, FOCUS_RING } from "./AdminSidebar";
import { cn } from "@/lib/utils";
import type { ShellAlerts } from "./AdminShell";

/** The pages that keep a count: the ones under Notifications in the company menu. */
const ALERT_PAGES = ORG_NAV.flatMap((item) => item.items ?? []).filter((page) => page.alert);

export function AdminAlertsBell({ alerts, pathname }: { alerts: ShellAlerts; pathname: string }) {
  // Opened "on a page", so going anywhere closes it.
  const [openAt, setOpenAt] = React.useState<string | null>(null);
  const open = openAt === pathname;
  const ref = React.useRef<HTMLDivElement>(null);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const panelId = React.useId();
  const total = ALERT_PAGES.reduce((sum, page) => sum + (page.alert ? alerts[page.alert] : 0), 0);

  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpenAt(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpenAt(null);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpenAt(open ? null : pathname)}
        aria-label={total > 0 ? `Notifications, ${total} waiting` : "Notifications"}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title="Notifications"
        className={cn(
          "relative flex h-11 w-11 items-center justify-center rounded-apple-sm text-dark-600 hover:bg-dark-100 hover:text-dark-900 md:h-9 md:w-9",
          open && "bg-dark-100 text-dark-900",
          FOCUS_RING
        )}
      >
        <Bell className="h-5 w-5" aria-hidden />
        {total > 0 && (
          <span
            className="absolute right-1 top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-apple-pill bg-red-600 px-1 text-[10px] font-semibold leading-none text-white ring-2 ring-white md:right-0 md:top-0"
            aria-hidden
          >
            {total > 99 ? "99+" : total}
          </span>
        )}
      </button>

      {open && (
        <nav
          id={panelId}
          aria-label="Notifications"
          className="absolute right-0 top-full z-10 mt-2 w-[min(17rem,calc(100vw-1rem))] rounded-apple-sm border border-dark-200 bg-white p-1 shadow-apple-lg"
        >
          <p className="px-3 pb-1.5 pt-2 text-[11px] font-semibold uppercase tracking-wider text-dark-500">Notifications</p>
          <ul>
            {ALERT_PAGES.map((page) => {
              const current = isPathActive(pathname, page.href, page.exact);
              return (
                <li key={page.href}>
                  <Link
                    href={page.href}
                    aria-current={current ? "page" : undefined}
                    onClick={() => setOpenAt(null)}
                    className={cn(
                      "flex min-h-11 items-center gap-2 rounded-[6px] px-3 text-[14px] lg:min-h-9",
                      FOCUS_RING,
                      current ? "bg-brand-50 font-semibold text-brand-800" : "text-dark-700 hover:bg-dark-100 hover:text-dark-900"
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{page.label}</span>
                    <AlertCount count={page.alert ? alerts[page.alert] : 0} />
                  </Link>
                </li>
              );
            })}
          </ul>
          {total === 0 && <p className="px-3 pb-2 pt-1 text-apple-sm text-dark-600">Nothing is waiting.</p>}
        </nav>
      )}
    </div>
  );
}
