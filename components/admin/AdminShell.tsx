"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import React from "react";
import { AlertTriangle, Menu } from "lucide-react";
import {
  adminRoutes,
  LOCATION_NAV,
  MOBILE_TAB_SECTION_KEYS,
  enumerateRoutePaths,
  isSectionActive,
  labelForSegment,
  slugFromPathname,
} from "@/lib/admin/routes";
import type { OrgNavAlert } from "@/lib/admin/routes";
import { ToastProvider } from "@/components/ui/Toast";
import { NavIcon } from "./NavIcon";
import { AdminSidebar, FOCUS_RING } from "./AdminSidebar";
import { AdminMenuSearch } from "./AdminMenuSearch";
import { AdminAlertsBell } from "./AdminAlertsBell";
import { cn } from "@/lib/utils";

export type ShellLocation = { id: string; name: string; slug: string; disabled: boolean };
export type ShellAdmin = { id: string; name: string | null; phone: string; role: "ROOT" | "FULL" | "SCOPED" };
/** What is waiting on each page under Notifications (services/admin-alerts.service). */
export type ShellAlerts = Record<OrgNavAlert, number>;
/** Server-resolved extras (optional so other callers don't break). */
export type ShellMeta = {
  /** The counts next to the pages under "Notifications" and on the bell. The menu keeps them fresh after the first paint. */
  alerts?: ShellAlerts;
  /** Org-level delivery switches; a banner shows when either is off. */
  comms?: { emailEnabled: boolean; smsEnabled: boolean };
};

const BARE_PATHS = new Set([adminRoutes.login(), adminRoutes.logout()]);
const NO_ALERTS: ShellAlerts = { general: 0, surveys: 0, cancellations: 0, unauthorizedPlayers: 0 };
/** How often the menu asks whether anything new is waiting. */
const ALERTS_EVERY_MS = 60_000;

/** The location last worked in, so the Location menu has something to show on a company page. */
const LAST_LOCATION_KEY = "tee24-admin:last-location";
const LAST_LOCATION_EVENT = "tee24-admin:last-location";

function subscribeLastLocation(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(LAST_LOCATION_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(LAST_LOCATION_EVENT, onChange);
  };
}
function readLastLocation(): string | null {
  try {
    return window.localStorage.getItem(LAST_LOCATION_KEY);
  } catch {
    return null;
  }
}

/* ────────────────────────────────────────────────────────────────────────── */

export function AdminShell({
  admin,
  locations,
  meta,
  children,
}: {
  admin: ShellAdmin | null;
  locations: ShellLocation[];
  meta?: ShellMeta;
  children: React.ReactNode;
}) {
  const pathname = usePathname();

  // Login / logout render without chrome.
  if (!admin || (pathname && BARE_PATHS.has(pathname))) {
    return <ToastProvider>{children}</ToastProvider>;
  }

  return (
    <ToastProvider>
      <Chrome admin={admin} locations={locations} pathname={pathname ?? "/admin"} meta={meta}>
        {children}
      </Chrome>
    </ToastProvider>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */

function Chrome({
  admin,
  locations,
  pathname,
  meta,
  children,
}: {
  admin: ShellAdmin;
  locations: ShellLocation[];
  pathname: string;
  meta?: ShellMeta;
  children: React.ReactNode;
}) {
  const alerts = useAlerts(meta?.alerts, pathname);
  const pausedChannels = [
    meta?.comms && !meta.comms.emailEnabled ? "email" : null,
    meta?.comms && !meta.comms.smsEnabled ? "SMS" : null,
  ].filter((x): x is string => Boolean(x));
  const activeSlug = slugFromPathname(pathname);
  const activeLocation = React.useMemo(
    () => (activeSlug ? locations.find((l) => l.slug === activeSlug) ?? null : null),
    [activeSlug, locations]
  );

  // Remember the location being worked in; on a company page the Location menu shows that one.
  const lastSlug = React.useSyncExternalStore(subscribeLastLocation, readLastLocation, () => null);
  React.useEffect(() => {
    if (!activeLocation) return;
    try {
      window.localStorage.setItem(LAST_LOCATION_KEY, activeLocation.slug);
      window.dispatchEvent(new Event(LAST_LOCATION_EVENT));
    } catch {}
  }, [activeLocation]);
  const menuLocation =
    activeLocation ?? locations.find((l) => l.slug === lastSlug) ?? (locations.length === 1 ? locations[0] : null);

  // Mobile drawer. It is opened "on a page", so going anywhere closes it.
  const [drawerAt, setDrawerAt] = React.useState<string | null>(null);
  const drawerOpen = drawerAt === pathname;
  const closeDrawer = React.useCallback(() => setDrawerAt(null), []);
  const menuButtonRef = React.useRef<HTMLButtonElement>(null);
  const closeButtonRef = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    if (!drawerOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Move focus into the drawer once it is on screen, and hand it back to the menu button on the way out.
    const frame = requestAnimationFrame(() => closeButtonRef.current?.focus());
    const menuButton = menuButtonRef.current;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeDrawer();
    // The drawer only exists below the desktop width; widening the window puts it away.
    const desktop = window.matchMedia("(min-width: 1024px)");
    const onWiden = () => desktop.matches && closeDrawer();
    window.addEventListener("keydown", onKey);
    desktop.addEventListener("change", onWiden);
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
      desktop.removeEventListener("change", onWiden);
      menuButton?.focus();
    };
  }, [drawerOpen, closeDrawer]);

  const crumbs = React.useMemo(() => buildBreadcrumbs(pathname, activeLocation), [pathname, activeLocation]);
  const title = crumbs[crumbs.length - 1]?.label ?? "Admin";

  return (
    <div className="flex min-h-dvh bg-apple-bg text-apple-text">
      {/* Skip link */}
      <a
        href="#admin-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-apple-sm focus:bg-white focus:px-3 focus:py-2 focus:shadow-apple-md"
      >
        Skip to content
      </a>

      {/* Mobile drawer backdrop */}
      {drawerOpen && (
        <div className="fixed inset-0 z-40 bg-black/30 backdrop-blur-sm lg:hidden" onClick={closeDrawer} aria-hidden />
      )}

      {/* Menu: a drawer on mobile, a sidebar that stays put while the page scrolls on desktop.
          While the drawer is closed it is hidden outright, so its links can't be tabbed to. */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-[min(88vw,320px)] flex-col border-r border-dark-200 bg-white",
          "motion-reduce:[transition:none]",
          "lg:visible lg:sticky lg:top-0 lg:z-auto lg:h-dvh lg:w-[272px] lg:shrink-0 lg:translate-x-0 lg:self-start",
          // Shown at once when opening; hidden only after it has slid away when closing.
          drawerOpen
            ? "visible translate-x-0 [transition:transform_200ms_ease-out]"
            : "invisible -translate-x-full [transition:transform_200ms_ease-out,visibility_0s_linear_200ms]"
        )}
        aria-label="Admin menu"
      >
        <AdminSidebar
          admin={admin}
          locations={locations}
          activeLocation={activeLocation}
          menuLocation={menuLocation}
          pathname={pathname}
          alerts={alerts}
          onClose={closeDrawer}
          closeRef={closeButtonRef}
        />
      </aside>

      {/* Main column (out of reach while the drawer covers it) */}
      <div className="flex min-w-0 flex-1 flex-col" inert={drawerOpen}>
        <header className="sticky top-0 z-30 border-b border-dark-200 bg-white/85 backdrop-blur-xl">
          <div className="flex h-14 items-center gap-1 px-2 sm:gap-2 sm:px-6">
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setDrawerAt(pathname)}
              className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-apple-sm text-dark-600 hover:bg-dark-100 hover:text-dark-900 lg:hidden", FOCUS_RING)}
              aria-label="Open menu"
              aria-expanded={drawerOpen}
            >
              <Menu className="h-5 w-5" aria-hidden />
            </button>

            {/* Mobile: current page title. Desktop: breadcrumbs. */}
            <div className="min-w-0 flex-1">
              <div className="truncate text-apple-base font-semibold lg:hidden">{title}</div>
              <Breadcrumbs items={crumbs} className="hidden lg:flex" />
            </div>

            <AdminMenuSearch locations={locations} currentSlug={menuLocation?.slug ?? null} pathname={pathname} />

            <AdminAlertsBell alerts={alerts} pathname={pathname} />
          </div>
        </header>

        {pausedChannels.length > 0 && (
          <div
            role="status"
            className="flex items-center gap-2 border-b border-apple-orange/30 bg-apple-orange/10 px-3 py-2 text-apple-xs text-apple-orange sm:px-6"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              Outbound <span className="font-semibold">{pausedChannels.join(" and ")}</span> is paused organization-wide. Members won&apos;t receive messages on{" "}
              {pausedChannels.length > 1 ? "these channels" : "this channel"}.
            </span>
            {(admin.role === "ROOT" || admin.role === "FULL") && (
              <Link href={adminRoutes.settingsEmail()} className="shrink-0 font-semibold underline-offset-2 hover:underline">
                Manage
              </Link>
            )}
          </div>
        )}

        <main
          id="admin-main"
          className={cn(
            "mx-auto w-full max-w-7xl flex-1 px-3 py-4 sm:px-6 sm:py-6",
            activeLocation ? "pb-[calc(4.5rem+env(safe-area-inset-bottom))] lg:pb-6" : ""
          )}
        >
          {children}
        </main>
      </div>

      {activeLocation && (
        <MobileTabBar slug={activeLocation.slug} pathname={pathname} onMenu={() => setDrawerAt(pathname)} hidden={drawerOpen} />
      )}
    </div>
  );
}

/* ───────────────────────────── Notification counts ─────────────────────── */

/**
 * The counts under Notifications. The server sends them with the page; after
 * that the menu asks again every minute, when the tab comes back into view and
 * on every page change, so a new alert shows up without a reload.
 */
function useAlerts(initial: ShellAlerts | undefined, pathname: string): ShellAlerts {
  // What the menu fetched, with the server's counts it replaced: a newer page from the server wins again.
  const [fetched, setFetched] = React.useState<{ over: ShellAlerts | undefined; alerts: ShellAlerts } | null>(null);
  const latest = React.useRef(initial);
  React.useEffect(() => {
    latest.current = initial;
  }, [initial]);

  const load = React.useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    try {
      const res = await fetch("/api/admin/notifications/alerts", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as { alerts?: ShellAlerts };
      if (json.alerts) setFetched({ over: latest.current, alerts: json.alerts });
    } catch {
      // Offline or signed out: keep what is showing.
    }
  }, []);

  React.useEffect(() => {
    const timer = window.setInterval(() => void load(), ALERTS_EVERY_MS);
    const onVisible = () => void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  // Moving between pages does not re-run the layout on the server, so ask then too (not on the first paint).
  const firstPath = React.useRef(pathname);
  React.useEffect(() => {
    if (firstPath.current === pathname) return;
    firstPath.current = "";
    void load();
  }, [pathname, load]);

  return fetched && fetched.over === initial ? fetched.alerts : (initial ?? NO_ALERTS);
}

/* ───────────────────────────── Mobile tab bar ──────────────────────────── */

/** The four most-used sections one thumb-tap away on a phone; "Menu" opens everything else. */
function MobileTabBar({ slug, pathname, onMenu, hidden }: { slug: string; pathname: string; onMenu: () => void; hidden: boolean }) {
  const tabs = LOCATION_NAV.filter((s) => (MOBILE_TAB_SECTION_KEYS as readonly string[]).includes(s.key));
  const item = "relative flex h-14 w-full flex-col items-center justify-center gap-1 text-[11px]";
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-30 border-t border-dark-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden"
      aria-label="Quick navigation"
      inert={hidden}
    >
      <ul className="grid grid-cols-5">
        {tabs.map((s) => {
          const active = isSectionActive(pathname, s, slug);
          return (
            <li key={s.key}>
              <Link
                href={s.href(slug)}
                aria-current={active ? "page" : undefined}
                className={cn(item, FOCUS_RING, active ? "font-semibold text-brand-800" : "font-medium text-dark-600")}
              >
                {active && <span className="absolute inset-x-5 top-0 h-0.5 rounded-full bg-brand-700" aria-hidden />}
                <NavIcon name={s.icon} className="h-5 w-5" />
                {s.label}
              </Link>
            </li>
          );
        })}
        <li>
          <button type="button" onClick={onMenu} className={cn(item, FOCUS_RING, "font-medium text-dark-600")}>
            <Menu className="h-5 w-5" aria-hidden />
            Menu
          </button>
        </li>
      </ul>
    </nav>
  );
}

/* ───────────────────────────── Breadcrumbs ─────────────────────────────── */

type Crumb = { label: string; href?: string };

// Routes that exist (with placeholders) — crumbs only link to known pages.
const KNOWN_PATHS = new Set(enumerateRoutePaths());

function buildBreadcrumbs(pathname: string, location: ShellLocation | null): Crumb[] {
  const parts = pathname.split("/").filter(Boolean); // ["admin", ...]
  const crumbs: Crumb[] = [{ label: "Admin", href: adminRoutes.home() }];
  if (parts.length <= 1) return [{ label: "Overview" }];

  let acc = "/admin";
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i];
    acc += `/${seg}`;
    const isLast = i === parts.length - 1;

    // Replace the location slug segment with the location name.
    let label = labelForSegment(decodeSafe(seg));
    if (location && parts[i - 1] === "locations" && decodeSafe(seg) === location.slug) label = location.name;

    // League pages are addressed by record ids, which mean nothing to a reader:
    // the league itself is just "League", and a player page is "Player".
    if (parts[1] === "league" && i === 2 && isLast) continue;
    if (parts[1] === "league" && parts[i - 1] === "player") label = "Player";

    // Skip pure container segments that have no page of their own (e.g. ".../settings").
    const probe = acc.replace(/\/admin\/locations\/[^/]+/, "/admin/locations/__slug__");
    const linkable = KNOWN_PATHS.has(probe);
    if (!isLast && !linkable && !(location && parts[i - 1] === "locations")) continue;

    crumbs.push({ label, href: isLast ? undefined : linkable ? acc : undefined });
  }
  return crumbs;
}

function Breadcrumbs({ items, className = "" }: { items: Crumb[]; className?: string }) {
  if (!items.length) return null;
  return (
    <nav aria-label="Breadcrumb" className={cn("min-w-0", className)}>
      <ol className="flex min-w-0 items-center gap-1.5 text-apple-sm">
        {items.map((c, i) => {
          const isLast = i === items.length - 1;
          return (
            <li key={`${c.label}-${i}`} className="flex min-w-0 items-center gap-1.5">
              {i > 0 && <span className="text-dark-400" aria-hidden>/</span>}
              {isLast || !c.href ? (
                <span className={cn("max-w-[32ch] truncate", isLast ? "font-semibold text-dark-900" : "text-dark-600")} aria-current={isLast ? "page" : undefined}>
                  {c.label}
                </span>
              ) : (
                <Link href={c.href} className="max-w-[32ch] truncate rounded text-dark-600 underline-offset-2 hover:text-dark-900 hover:underline">
                  {c.label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
