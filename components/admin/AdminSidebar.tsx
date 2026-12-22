"use client";

/**
 * The admin menu (sidebar on desktop, drawer on mobile).
 *
 * Two short menus instead of one long one:
 *  - "Location": everything about one location (pick which at the top).
 *  - "Company": everything that spans locations.
 * The tab only chooses which menu is on screen; it never navigates. It follows
 * the page: a location page shows the Location menu, a company page the Company one.
 *
 * Inside a menu, pages sit in small labelled groups, and a section with
 * sub-pages opens in place. The section holding the current page is open; one
 * opened by hand stays open until you go somewhere, then the menu tidies back
 * to where you are.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import React from "react";
import { Check, ChevronDown, ChevronRight, LogOut, MapPin, X } from "lucide-react";
import {
  adminRoutes,
  activeSectionKey,
  enumerateRoutePaths,
  isPathActive,
  LOCATION_NAV,
  LOCATION_NAV_GROUPS,
  ORG_NAV,
  ORG_NAV_GROUPS,
  type NavIcon as NavIconName,
} from "@/lib/admin/routes";
import { NavIcon } from "./NavIcon";
import { cn } from "@/lib/utils";
import type { ShellAdmin, ShellAlerts, ShellLocation } from "./AdminShell";

export type MenuTab = "location" | "company";

/** Keyboard focus ring drawn inside the row, so a clipping parent can't cut it off. */
export const FOCUS_RING =
  "focus-visible:shadow-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600";

const ROW =
  "flex min-h-11 w-full items-center gap-3 rounded-apple-sm px-3 text-left text-[14px] leading-5 transition-colors duration-150 lg:min-h-9";
const ROW_IDLE = "font-medium text-dark-700 hover:bg-dark-100 hover:text-dark-900";
const ROW_CURRENT = "bg-brand-50 font-semibold text-brand-800";

const KNOWN_PATHS = new Set(enumerateRoutePaths());

export function AdminSidebar({
  admin,
  locations,
  activeLocation,
  menuLocation,
  pathname,
  alerts,
  onClose,
  closeRef,
}: {
  admin: ShellAdmin;
  locations: ShellLocation[];
  /** The location the page belongs to, if it is a location page. */
  activeLocation: ShellLocation | null;
  /** The location whose menu to show: the page's, else the last one worked in. */
  menuLocation: ShellLocation | null;
  pathname: string;
  /** How much is waiting on each page under Notifications. */
  alerts: ShellAlerts;
  onClose: () => void;
  closeRef: React.Ref<HTMLButtonElement>;
}) {
  const uid = React.useId();
  const navRef = React.useRef<HTMLDivElement>(null);

  // The tab follows the page; choosing the other one lasts until you navigate.
  const [picked, setPicked] = React.useState<{ path: string; tab: MenuTab } | null>(null);
  const tab: MenuTab = picked?.path === pathname ? picked.tab : activeLocation ? "location" : "company";
  const selectTab = (next: MenuTab) => setPicked({ path: pathname, tab: next });

  // Company sections (Notifications) closed by hand. Kept here so it survives a look at the other menu.
  const [closedCompany, setClosedCompany] = React.useState<Record<string, boolean>>({});

  // Keep the current page's row in view (long menus on short screens): if it is
  // cut off, bring it to the middle. Checked again once sections have finished
  // opening and closing, since that moves the rows.
  const shownTab = React.useRef(tab);
  React.useEffect(() => {
    // A different menu starts from its top, not from wherever the other one was scrolled to.
    if (shownTab.current !== tab && navRef.current) navRef.current.scrollTop = 0;
    shownTab.current = tab;
    const reveal = () => {
      const panel = navRef.current;
      const row = panel?.querySelector('[aria-current="page"]');
      if (!panel || !row) return;
      const p = panel.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      if (r.top < p.top || r.bottom > p.bottom) panel.scrollTop += r.top - p.top - (p.height - r.height) / 2;
    };
    reveal();
    const later = window.setTimeout(reveal, 260);
    return () => window.clearTimeout(later);
  }, [pathname, tab]);

  const tabs: Array<{ key: MenuTab; label: string }> = [
    { key: "location", label: "Location" },
    { key: "company", label: "Company" },
  ];

  return (
    <>
      <div className="flex h-14 shrink-0 items-center justify-between px-4">
        <Link
          href={adminRoutes.home()}
          className={cn("flex min-h-11 items-center gap-2.5 rounded-apple-sm pr-2 text-apple-lg font-semibold tracking-tight", FOCUS_RING)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/tee24-logo.png" alt="Tee24 Indoor Golf Center" width={53} height={40} className="h-10 w-auto shrink-0" />
          Admin
        </Link>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          className={cn("flex h-11 w-11 items-center justify-center rounded-apple-sm text-dark-600 hover:bg-dark-100 hover:text-dark-900 lg:hidden", FOCUS_RING)}
          aria-label="Close menu"
        >
          <X className="h-5 w-5" aria-hidden />
        </button>
      </div>

      <div className="shrink-0 px-3 pb-3">
        <div role="tablist" aria-label="Menu" className="grid grid-cols-2 gap-1 rounded-apple-sm bg-dark-100 p-1">
          {tabs.map((t, i) => {
            const selected = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                id={`${uid}-tab-${t.key}`}
                aria-selected={selected}
                aria-controls={`${uid}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectTab(t.key)}
                onKeyDown={(e) => {
                  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
                  e.preventDefault();
                  const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
                  selectTab(next.key);
                  document.getElementById(`${uid}-tab-${next.key}`)?.focus();
                }}
                className={cn(
                  "flex min-h-11 items-center justify-center rounded-[6px] px-2 text-apple-sm transition-colors duration-150 lg:min-h-8",
                  FOCUS_RING,
                  selected ? "bg-white font-semibold text-dark-900 shadow-apple" : "font-medium text-dark-600 hover:text-dark-900"
                )}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      <div
        ref={navRef}
        role="tabpanel"
        id={`${uid}-panel`}
        aria-labelledby={`${uid}-tab-${tab}`}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4"
        style={{ overflowAnchor: "none" }}
      >
        {tab === "location" ? (
          menuLocation ? (
            <>
              <LocationPicker locations={locations} shown={menuLocation} pathname={pathname} activeSlug={activeLocation?.slug ?? null} />
              <LocationMenu slug={menuLocation.slug} name={menuLocation.name} pathname={pathname} />
            </>
          ) : (
            <ChooseLocation locations={locations} />
          )
        ) : (
          <CompanyMenu
            pathname={pathname}
            alerts={alerts}
            closed={closedCompany}
            onToggle={(label) => setClosedCompany((cur) => ({ ...cur, [label]: !cur[label] }))}
          />
        )}
      </div>

      <div className="shrink-0 border-t border-dark-200 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="flex items-center gap-3 pl-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-dark-100 text-apple-xs font-semibold text-dark-700" aria-hidden>
            {initials(admin.name) || "A"}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-apple-sm font-medium text-dark-900">{admin.name || admin.phone}</div>
            <div className="text-apple-xs text-dark-500">{roleLabel(admin.role)}</div>
          </div>
          <a
            href={adminRoutes.logout()}
            className={cn("flex h-11 w-11 items-center justify-center rounded-apple-sm text-dark-600 hover:bg-apple-red/10 hover:text-apple-red lg:h-9 lg:w-9", FOCUS_RING)}
            aria-label="Sign out"
            title="Sign out"
          >
            <LogOut className="h-4 w-4" aria-hidden />
          </a>
        </div>
      </div>
    </>
  );
}

/* ───────────────────────────── Location menu ───────────────────────────── */

function LocationMenu({ slug, name, pathname }: { slug: string; name: string; pathname: string }) {
  const uid = React.useId();
  const currentKey = activeSectionKey(pathname, slug);
  // Sections opened or closed by hand. That only lasts while you stay on the page:
  // once you go somewhere, the menu follows the page again.
  const here = `${slug} ${pathname}`;
  const [byHand, setByHand] = React.useState<{ at: string; open: Record<string, boolean> }>({ at: here, open: {} });
  const handOpen = byHand.at === here ? byHand.open : {};
  const isOpen = (key: string) => handOpen[key] ?? key === currentKey;

  return (
    <nav aria-label={`${name} menu`}>
      {LOCATION_NAV_GROUPS.map((group) => {
        const sections = LOCATION_NAV.filter((s) => s.group === group.key);
        if (!sections.length) return null;
        const labelId = `${uid}-${group.key}`;
        return (
          <div key={group.key}>
            <GroupLabel id={labelId}>{group.label}</GroupLabel>
            <ul aria-labelledby={labelId} className="space-y-0.5">
              {sections.map((section) =>
                section.items.length === 0 ? (
                  <li key={section.key}>
                    <NavLink href={section.href(slug)} icon={section.icon} current={section.key === currentKey}>
                      {section.label}
                    </NavLink>
                  </li>
                ) : (
                  <SectionRow
                    key={section.key}
                    icon={section.icon}
                    label={section.label}
                    pages={section.items.map((item) => {
                      const href = item.href(slug);
                      return { href, label: item.label, current: isPathActive(pathname, href, item.exact) };
                    })}
                    open={isOpen(section.key)}
                    holdsCurrentPage={section.key === currentKey}
                    onToggle={() => setByHand({ at: here, open: { ...handOpen, [section.key]: !isOpen(section.key) } })}
                  />
                )
              )}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

type SectionPage = { href: string; label: string; current: boolean; /** How much is waiting on the page, if it keeps count. */ count?: number };

/**
 * A menu row that opens its pages in place. A page that keeps count shows it
 * beside its name; closed, the row carries the total so nothing waiting is hidden.
 */
function SectionRow({
  icon,
  label,
  pages,
  open,
  holdsCurrentPage,
  onToggle,
}: {
  icon: NavIconName;
  label: string;
  pages: SectionPage[];
  open: boolean;
  holdsCurrentPage: boolean;
  onToggle: () => void;
}) {
  const listId = React.useId();
  const total = pages.reduce((sum, page) => sum + (page.count ?? 0), 0);
  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={listId}
        className={cn(ROW, FOCUS_RING, holdsCurrentPage ? "font-semibold text-dark-900 hover:bg-dark-100" : ROW_IDLE)}
      >
        <NavIcon name={icon} className={cn("h-[18px] w-[18px] shrink-0", holdsCurrentPage ? "text-brand-700" : "text-dark-500")} />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {!open && <AlertCount count={total} />}
        <ChevronRight
          className={cn("h-4 w-4 shrink-0 text-dark-500 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-90")}
          aria-hidden
        />
      </button>
      {/* Height animates between 0 and the list's own height; closed lists are out of tab order. */}
      <div
        className="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
        style={{ gridTemplateRows: open ? "1fr" : "0fr" }}
      >
        <div id={listId} inert={!open} className="min-h-0 overflow-hidden">
          <ul className="ml-[21px] mt-0.5 space-y-0.5 border-l border-dark-200 pb-1 pl-2.5">
            {pages.map((page) => (
              <li key={page.href}>
                <Link
                  href={page.href}
                  aria-current={page.current ? "page" : undefined}
                  className={cn(
                    "flex min-h-11 items-center gap-2 rounded-apple-sm px-3 text-[14px] leading-5 transition-colors duration-150 lg:min-h-8",
                    FOCUS_RING,
                    page.current ? ROW_CURRENT : "text-dark-600 hover:bg-dark-100 hover:text-dark-900"
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{page.label}</span>
                  <AlertCount count={page.count ?? 0} />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </li>
  );
}

/* ───────────────────────────── Company menu ────────────────────────────── */

function CompanyMenu({
  pathname,
  alerts,
  closed,
  onToggle,
}: {
  pathname: string;
  alerts: ShellAlerts;
  /** Sections closed by hand, by label. They start open, so each page's count is in view. */
  closed: Record<string, boolean>;
  onToggle: (label: string) => void;
}) {
  const uid = React.useId();
  return (
    <nav aria-label="Company menu">
      {ORG_NAV_GROUPS.map((group) => {
        const items = ORG_NAV.filter((i) => i.group === group.key);
        if (!items.length) return null;
        const labelId = `${uid}-${group.key}`;
        return (
          <div key={group.key}>
            {group.label && <GroupLabel id={labelId}>{group.label}</GroupLabel>}
            <ul aria-labelledby={group.label ? labelId : undefined} className="space-y-0.5">
              {items.map((item) => {
                if (!item.items?.length) {
                  return (
                    <li key={item.href}>
                      <NavLink href={item.href} icon={item.icon} current={isPathActive(pathname, item.href, item.exact)}>
                        {item.label}
                      </NavLink>
                    </li>
                  );
                }
                const pages = item.items.map((sub) => ({
                  href: sub.href,
                  label: sub.label,
                  current: isPathActive(pathname, sub.href, sub.exact),
                  count: sub.alert ? alerts[sub.alert] : undefined,
                }));
                return (
                  <SectionRow
                    key={item.label}
                    icon={item.icon}
                    label={item.label}
                    pages={pages}
                    open={!closed[item.label]}
                    holdsCurrentPage={pages.some((page) => page.current)}
                    onToggle={() => onToggle(item.label)}
                  />
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

/* ───────────────────────────── Location picker ─────────────────────────── */

/**
 * Which location the menu is for. Switching while on a location page keeps you
 * on the same page at the other location (Bookings → Bookings); from anywhere
 * else it opens that location's dashboard.
 */
function LocationPicker({
  locations,
  shown,
  pathname,
  activeSlug,
}: {
  locations: ShellLocation[];
  shown: ShellLocation;
  pathname: string;
  activeSlug: string | null;
}) {
  const [open, setOpen] = React.useState(false);
  const router = useRouter();
  const ref = React.useRef<HTMLDivElement>(null);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const listId = React.useId();

  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const hrefFor = (slug: string) => {
    if (activeSlug) {
      const prefix = adminRoutes.loc.root(activeSlug);
      const rest = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : "";
      // Only pages that exist at every location (no member or booking ids in the URL).
      if (rest && KNOWN_PATHS.has(`/admin/locations/__slug__${rest}`)) return `${adminRoutes.loc.root(slug)}${rest}`;
    }
    return adminRoutes.loc.dashboard(slug);
  };

  return (
    <div ref={ref} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        className={cn(
          "flex min-h-11 w-full items-center gap-2.5 rounded-apple-sm border border-dark-200 bg-white px-3 py-2 text-left transition-colors duration-150 hover:border-dark-400",
          FOCUS_RING
        )}
      >
        <MapPin className="h-[18px] w-[18px] shrink-0 text-brand-700" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="sr-only">Location: </span>
          <span className="block truncate text-[14px] font-semibold text-dark-900">{shown.name}</span>
        </span>
        <ChevronDown className={cn("h-4 w-4 shrink-0 text-dark-500 transition-transform duration-200 motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
      </button>

      {open && (
        <div className="absolute left-0 right-0 z-10 mt-1 rounded-apple-sm border border-dark-200 bg-white p-1 shadow-apple-lg">
          <div id={listId} role="listbox" aria-label="Location" className="max-h-72 overflow-y-auto">
            {locations.length === 0 && <div className="px-3 py-2 text-apple-sm text-dark-600">No locations available</div>}
            {locations.map((l) => {
              const selected = l.slug === shown.slug;
              return (
                <button
                  key={l.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    setOpen(false);
                    router.push(hrefFor(l.slug));
                  }}
                  className={cn(
                    "flex min-h-11 w-full items-center gap-2 rounded-[6px] px-3 text-left text-[14px] hover:bg-dark-100 lg:min-h-9",
                    FOCUS_RING,
                    selected ? "font-semibold text-dark-900" : "text-dark-700"
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{l.name}</span>
                  {l.disabled && (
                    <span className="rounded-full bg-apple-red/10 px-1.5 py-0.5 text-[11px] font-medium text-red-700">Disabled</span>
                  )}
                  {selected && <Check className="h-4 w-4 shrink-0 text-brand-700" aria-hidden />}
                </button>
              );
            })}
          </div>
          <div className="my-1 border-t border-dark-200" />
          <Link
            href={adminRoutes.locations()}
            onClick={() => setOpen(false)}
            className={cn("flex min-h-11 items-center gap-2 rounded-[6px] px-3 text-[14px] text-dark-700 hover:bg-dark-100 hover:text-dark-900 lg:min-h-9", FOCUS_RING)}
          >
            Manage all locations
            <ChevronRight className="ml-auto h-4 w-4 text-dark-500" aria-hidden />
          </Link>
        </div>
      )}
    </div>
  );
}

/** The Location menu before any location has been worked in: the list of locations is the menu. */
function ChooseLocation({ locations }: { locations: ShellLocation[] }) {
  const labelId = React.useId();
  if (!locations.length) {
    return <p className="px-3 pt-2 text-apple-sm text-dark-600">You don&apos;t have access to a location yet.</p>;
  }
  return (
    <nav aria-label="Locations" className="-mt-3">
      <GroupLabel id={labelId}>Choose a location</GroupLabel>
      <ul aria-labelledby={labelId} className="space-y-0.5">
        {locations.map((l) => (
          <li key={l.id}>
            <NavLink href={adminRoutes.loc.dashboard(l.slug)} icon="map-pin" current={false}>
              {l.name}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/* ───────────────────────────── Small pieces ────────────────────────────── */

function GroupLabel({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <p id={id} className="px-3 pb-1.5 pt-5 text-[11px] font-semibold uppercase tracking-wider text-dark-500">
      {children}
    </p>
  );
}

function NavLink({
  href,
  icon,
  current,
  children,
}: {
  href: string;
  icon: NavIconName;
  current: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link href={href} aria-current={current ? "page" : undefined} className={cn(ROW, FOCUS_RING, current ? ROW_CURRENT : ROW_IDLE)}>
      <NavIcon name={icon} className={cn("h-[18px] w-[18px] shrink-0", current ? "text-brand-700" : "text-dark-500")} />
      <span className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
    </Link>
  );
}

/** The red number beside a page: how much is waiting there. Nothing waiting, nothing shown. */
export function AlertCount({ count, className = "" }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      className={cn(
        "inline-flex h-5 min-w-[1.25rem] shrink-0 items-center justify-center rounded-apple-pill bg-red-600 px-1.5 text-[11px] font-semibold leading-none text-white",
        className
      )}
    >
      {count > 99 ? "99+" : count}
      <span className="sr-only"> waiting</span>
    </span>
  );
}

function initials(name: string | null): string {
  if (!name) return "";
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

function roleLabel(role: ShellAdmin["role"]): string {
  return role === "ROOT" ? "Root admin" : role === "FULL" ? "Full access" : "Location admin";
}
