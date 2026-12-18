/**
 * Single source of truth for every admin URL.
 *
 * Rules:
 *  1. Never hand-write "/admin/..." strings in components. Use `adminRoutes`.
 *  2. Every route here must have a matching `page.tsx` under `app/`. The
 *     `scripts/verify-admin-routes.mjs` script runs on `prebuild` and fails the
 *     build if any route in this file (or in ADMIN_NAV) has no page — so a
 *     dead link can never ship to production.
 *  3. The sidebar (ADMIN_NAV / LOCATION_NAV) and breadcrumbs are generated from
 *     this file, so navigation and pages can't drift apart.
 *
 * This module is imported by both client and server components — keep it free
 * of server-only imports.
 */

const enc = (s: string) => encodeURIComponent(s);

export const MEMBER_PROFILE_TABS = [
  "memberships",
  "payments",
  "documents",
  "attendance",
  "activity",
  "messaging",
  "family",
  "notes",
] as const;
export type MemberProfileTab = (typeof MEMBER_PROFILE_TABS)[number];

export const adminRoutes = {
  // ── Auth ────────────────────────────────────────────────────────────────
  login: () => "/admin/login",
  logout: () => "/admin/logout",

  // ── Organization level ──────────────────────────────────────────────────
  home: () => "/admin",
  franchise: () => "/admin/franchise",
  locations: () => "/admin/locations",
  members: () => "/admin/members",
  cancellations: () => "/admin/cancellations",
  admins: () => "/admin/admins",
  adminNew: () => "/admin/admins/new",
  adminDetail: (id: string) => `/admin/admins/${enc(id)}`,
  bayApp: () => "/admin/bay-app",
  checkIns: () => "/admin/check-ins",
  checkInAnalytics: () => "/admin/check-ins/analytics",
  unauthorizedPlayers: () => "/admin/unauthorized-players",
  /** Notifications -> Surveys: what groups reported about their bay at the kiosk. */
  surveys: () => "/admin/notifications/surveys",
  /** The same page, opened on one survey. */
  survey: (id: string) => `/admin/notifications/surveys?focus=${enc(id)}`,
  doorAccess: () => "/admin/door-access",
  inbox: () => "/admin/inbox",
  messaging: () => "/admin/messaging",
  mobileApp: () => "/admin/mobile-app",
  league: () => "/admin/league",
  leagueDetail: (id: string) => `/admin/league/${enc(id)}`,
  leaguePlayer: (id: string, playerId: string) => `/admin/league/${enc(id)}/player/${enc(playerId)}`,
  tasks: () => "/admin/tasks",
  notifications: () => "/admin/notifications",
  settings: () => "/admin/settings",
  settingsAuditLog: () => "/admin/settings/audit-log",
  settingsHealth: () => "/admin/settings/health",
  settingsMigration: () => "/admin/settings/migration",
  settingsChurnModel: () => "/admin/settings/churn-model",
  settingsEmail: () => "/admin/settings/email",

  // ── Per-location ────────────────────────────────────────────────────────
  loc: {
    root: (slug: string) => `/admin/locations/${enc(slug)}`,
    dashboard: (slug: string) => `/admin/locations/${enc(slug)}/dashboard`,
    /** The organization overview for one location: summary, today, financial, members, visits, forecast. */
    analytics: (slug: string) => `/admin/locations/${enc(slug)}/analytics`,
    troubleshoot: (slug: string) => `/admin/locations/${enc(slug)}/troubleshoot`,
    bayAlerts: (slug: string) => `/admin/locations/${enc(slug)}/bay-alerts`,
    checkIns: (slug: string) => `/admin/locations/${enc(slug)}/check-ins`,
    cancellations: (slug: string) => `/admin/locations/${enc(slug)}/cancellations`,
    checkInAnalytics: (slug: string) => `/admin/locations/${enc(slug)}/check-ins/analytics`,

    scheduling: {
      root: (slug: string) => `/admin/locations/${enc(slug)}/scheduling`,
      bookings: (slug: string) => `/admin/locations/${enc(slug)}/scheduling/bookings`,
      bays: (slug: string) => `/admin/locations/${enc(slug)}/scheduling/bays`,
      notifications: (slug: string) => `/admin/locations/${enc(slug)}/scheduling/notifications`,
      maintenance: (slug: string) => `/admin/locations/${enc(slug)}/scheduling/maintenance`,
      events: (slug: string) => `/admin/locations/${enc(slug)}/scheduling/events`,
      settings: (slug: string) => `/admin/locations/${enc(slug)}/scheduling/settings`,
    },

    members: {
      root: (slug: string) => `/admin/locations/${enc(slug)}/members`,
      list: (slug: string) => `/admin/locations/${enc(slug)}/members/list`,
      alerts: (slug: string) => `/admin/locations/${enc(slug)}/members/alerts`,
      analytics: (slug: string) => `/admin/locations/${enc(slug)}/members/analytics`,
      new: (slug: string) => `/admin/locations/${enc(slug)}/members/list/new`,
      detail: (slug: string, id: string) => `/admin/locations/${enc(slug)}/members/list/${enc(id)}`,
      detailTab: (slug: string, id: string, tab: MemberProfileTab) =>
        `/admin/locations/${enc(slug)}/members/list/${enc(id)}/${tab}`,
      import: (slug: string) => `/admin/locations/${enc(slug)}/members/settings/import`,
      merge: (slug: string) => `/admin/locations/${enc(slug)}/members/settings/merge`,
      memberships: (slug: string) => `/admin/locations/${enc(slug)}/members/memberships`,
      /** Same screen as sales.giftCertificates, kept with the members so it is easy to find. */
      giftCertificates: (slug: string) => `/admin/locations/${enc(slug)}/members/gift-certificates`,
      membershipNew: (slug: string) => `/admin/locations/${enc(slug)}/members/memberships/new`,
      documents: (slug: string) => `/admin/locations/${enc(slug)}/members/documents`,
      documentNew: (slug: string) => `/admin/locations/${enc(slug)}/members/documents/new`,
      documentEdit: (slug: string, id: string) => `/admin/locations/${enc(slug)}/members/documents/${enc(id)}`,
      attendance: (slug: string) => `/admin/locations/${enc(slug)}/members/attendance`,
      tags: (slug: string) => `/admin/locations/${enc(slug)}/members/tags`,
      customFields: (slug: string) => `/admin/locations/${enc(slug)}/members/custom-fields`,
      settings: (slug: string) => `/admin/locations/${enc(slug)}/members/settings`,
    },

    billing: {
      root: (slug: string) => `/admin/locations/${enc(slug)}/billing`,
      today: (slug: string) => `/admin/locations/${enc(slug)}/billing/today`,
      month: (slug: string) => `/admin/locations/${enc(slug)}/billing/month`,
      payments: (slug: string) => `/admin/locations/${enc(slug)}/billing/payments`,
      recurring: (slug: string) => `/admin/locations/${enc(slug)}/billing/recurring`,
      discounts: (slug: string) => `/admin/locations/${enc(slug)}/billing/discounts`,
      discountNew: (slug: string) => `/admin/locations/${enc(slug)}/billing/discounts/new`,
      discountDetail: (slug: string, id: string) => `/admin/locations/${enc(slug)}/billing/discounts/${enc(id)}`,
      invoiceDetail: (slug: string, id: string) => `/admin/locations/${enc(slug)}/billing/invoices/${enc(id)}`,
      accounting: (slug: string) => `/admin/locations/${enc(slug)}/billing/accounting`,
      cardAccounts: (slug: string) => `/admin/locations/${enc(slug)}/billing/card-accounts`,
      settings: (slug: string) => `/admin/locations/${enc(slug)}/billing/settings`,
    },

    marketing: {
      root: (slug: string) => `/admin/locations/${enc(slug)}/marketing`,
      visitors: (slug: string) => `/admin/locations/${enc(slug)}/marketing/visitors`,
      messaging: (slug: string) => `/admin/locations/${enc(slug)}/marketing/messaging`,
      compose: (slug: string) => `/admin/locations/${enc(slug)}/marketing/messaging/compose`,
      templates: (slug: string) => `/admin/locations/${enc(slug)}/marketing/templates`,
      automations: (slug: string) => `/admin/locations/${enc(slug)}/marketing/automations`,
      automationNew: (slug: string) => `/admin/locations/${enc(slug)}/marketing/automations/new`,
      automationDetail: (slug: string, id: string) => `/admin/locations/${enc(slug)}/marketing/automations/${enc(id)}`,
      inbox: (slug: string) => `/admin/locations/${enc(slug)}/marketing/inbox`,
      referrals: (slug: string) => `/admin/locations/${enc(slug)}/marketing/referrals`,
      signupForms: (slug: string) => `/admin/locations/${enc(slug)}/marketing/signup-forms`,
      signupFormNew: (slug: string) => `/admin/locations/${enc(slug)}/marketing/signup-forms/new`,
      signupFormDetail: (slug: string, id: string) => `/admin/locations/${enc(slug)}/marketing/signup-forms/${enc(id)}`,
      settings: (slug: string) => `/admin/locations/${enc(slug)}/marketing/settings`,
    },

    sales: {
      root: (slug: string) => `/admin/locations/${enc(slug)}/sales`,
      list: (slug: string) => `/admin/locations/${enc(slug)}/sales/list`,
      products: (slug: string) => `/admin/locations/${enc(slug)}/sales/products`,
      productNew: (slug: string) => `/admin/locations/${enc(slug)}/sales/products/new`,
      productDetail: (slug: string, id: string) => `/admin/locations/${enc(slug)}/sales/products/${enc(id)}`,
      giftCards: (slug: string) => `/admin/locations/${enc(slug)}/sales/gift-cards`,
      giftCertificates: (slug: string) => `/admin/locations/${enc(slug)}/sales/gift-certificates`,
      report: (slug: string) => `/admin/locations/${enc(slug)}/sales/report`,
    },

    settings: {
      details: (slug: string) => `/admin/locations/${enc(slug)}`,
      hours: (slug: string) => `/admin/locations/${enc(slug)}/settings/hours`,
      bayApp: (slug: string) => `/admin/locations/${enc(slug)}/settings/bay-app`,
      kisi: (slug: string) => `/admin/locations/${enc(slug)}/settings/kisi`,
      comms: (slug: string) => `/admin/locations/${enc(slug)}/settings/comms`,
      tax: (slug: string) => `/admin/locations/${enc(slug)}/settings/tax`,
      admins: (slug: string) => `/admin/locations/${enc(slug)}/settings/admins`,
    },
  },
} as const;

/* ────────────────────────────────────────────────────────────────────────── */
/* Navigation model (consumed by the sidebar, mobile tab bar, breadcrumbs)   */
/* ────────────────────────────────────────────────────────────────────────── */

export type NavIcon =
  | "dashboard" | "calendar" | "users" | "card" | "megaphone" | "settings"
  | "building" | "map-pin" | "shield" | "app-window" | "bell" | "check-square" | "wrench"
  | "door-open" | "log-in" | "inbox" | "smartphone" | "trophy" | "user-x" | "alert" | "shopping-bag" | "bar-chart";

export type NavLeaf = {
  label: string;
  href: (slug: string) => string;
  /** Highlight only on exact match (for section "overview" pages) */
  exact?: boolean;
  /** Other words people look for this page by (menu search only; never shown). */
  keywords?: string;
};

/** The menu is read in short groups rather than one long list. */
export type NavGroupKey = string;
export type NavGroup = { key: NavGroupKey; label: string };

export type NavSection = {
  key: string;
  label: string;
  icon: NavIcon;
  /** Which group of the location menu the section sits in (see LOCATION_NAV_GROUPS). */
  group: NavGroupKey;
  /** Landing page for the section (used by the mobile tab bar) */
  href: (slug: string) => string;
  /** Any page under this path belongs to the section, even one with no menu entry of its own. */
  root?: (slug: string) => string;
  items: NavLeaf[];
  keywords?: string;
};

/** Groups of the location menu, in the order they are shown. */
export const LOCATION_NAV_GROUPS: NavGroup[] = [
  { key: "daily", label: "Daily" },
  { key: "members", label: "Members" },
  { key: "business", label: "Business" },
  { key: "setup", label: "Support & setup" },
];

/**
 * Per-location information architecture.
 *
 * Labels are sentence case. Inside a section the pages used most come first and
 * its settings page comes last.
 */
export const LOCATION_NAV: NavSection[] = [
  // ── Daily ───────────────────────────────────────────────────────────────
  {
    key: "dashboard",
    label: "Dashboard",
    icon: "dashboard",
    group: "daily",
    href: adminRoutes.loc.dashboard,
    items: [],
    keywords: "home today",
  },
  {
    key: "check-ins",
    label: "Check-ins",
    icon: "log-in",
    group: "daily",
    href: adminRoutes.loc.checkIns,
    items: [],
    keywords: "check ins visits door unlock",
  },
  {
    key: "scheduling",
    label: "Scheduling",
    icon: "calendar",
    group: "daily",
    href: adminRoutes.loc.scheduling.bookings,
    root: adminRoutes.loc.scheduling.root,
    items: [
      { label: "Bookings", href: adminRoutes.loc.scheduling.bookings, keywords: "reservations calendar tee times" },
      { label: "Bays", href: adminRoutes.loc.scheduling.bays, keywords: "simulators" },
      { label: "Events", href: adminRoutes.loc.scheduling.events },
      { label: "Maintenance", href: adminRoutes.loc.scheduling.maintenance, keywords: "block bay closed" },
      { label: "Notifications", href: adminRoutes.loc.scheduling.notifications, keywords: "reminders confirmation texts emails" },
      { label: "Booking settings", href: adminRoutes.loc.scheduling.settings, keywords: "rules limits duration" },
    ],
  },

  // ── Members ─────────────────────────────────────────────────────────────
  {
    key: "members",
    label: "Members",
    icon: "users",
    group: "members",
    href: adminRoutes.loc.members.list,
    root: adminRoutes.loc.members.root,
    items: [
      { label: "All members", href: adminRoutes.loc.members.list, keywords: "list people find search" },
      { label: "Alerts", href: adminRoutes.loc.members.alerts },
      { label: "Analytics", href: adminRoutes.loc.members.analytics, keywords: "churn growth retention new members lifetime value ltv returning history" },
      { label: "Memberships", href: adminRoutes.loc.members.memberships, keywords: "plans pricing" },
      { label: "Gift certificates", href: adminRoutes.loc.members.giftCertificates, keywords: "gifted membership day pass present bought buyer recipient redeem redeemed" },
      { label: "Documents", href: adminRoutes.loc.members.documents, keywords: "waivers agreements signatures" },
      { label: "Attendance", href: adminRoutes.loc.members.attendance, keywords: "visits heatmap" },
      { label: "Tags", href: adminRoutes.loc.members.tags },
      { label: "Custom fields", href: adminRoutes.loc.members.customFields },
      { label: "Member settings", href: adminRoutes.loc.members.settings, keywords: "import merge duplicates" },
    ],
  },
  {
    key: "cancellations",
    label: "Cancellation requests",
    icon: "user-x",
    group: "members",
    href: adminRoutes.loc.cancellations,
    items: [],
    keywords: "cancel quit leaving",
  },

  // ── Business ────────────────────────────────────────────────────────────
  {
    key: "analytics",
    label: "Analytics",
    icon: "bar-chart",
    group: "business",
    href: adminRoutes.loc.analytics,
    items: [],
    keywords: "overview reports revenue financial members churn visits forecast summary",
  },
  {
    key: "billing",
    label: "Billing",
    icon: "card",
    group: "business",
    href: adminRoutes.loc.billing.root,
    root: adminRoutes.loc.billing.root,
    items: [
      { label: "Overview", href: adminRoutes.loc.billing.root, exact: true, keywords: "revenue" },
      { label: "Today", href: adminRoutes.loc.billing.today },
      { label: "This month", href: adminRoutes.loc.billing.month },
      { label: "Payments", href: adminRoutes.loc.billing.payments, keywords: "invoices charges refunds" },
      { label: "Recurring", href: adminRoutes.loc.billing.recurring, keywords: "subscriptions renewals" },
      { label: "Discounts", href: adminRoutes.loc.billing.discounts, keywords: "promo codes coupons" },
      { label: "Accounting", href: adminRoutes.loc.billing.accounting, keywords: "export quickbooks" },
      { label: "Card accounts", href: adminRoutes.loc.billing.cardAccounts, keywords: "square" },
      { label: "Billing settings", href: adminRoutes.loc.billing.settings, keywords: "dunning retries square" },
    ],
  },
  {
    key: "sales",
    label: "Sales",
    icon: "shopping-bag",
    group: "business",
    href: adminRoutes.loc.sales.root,
    root: adminRoutes.loc.sales.root,
    items: [
      { label: "New sale", href: adminRoutes.loc.sales.root, exact: true, keywords: "sell checkout register" },
      { label: "Sales history", href: adminRoutes.loc.sales.list },
      { label: "Products", href: adminRoutes.loc.sales.products, keywords: "inventory items" },
      { label: "Gift cards", href: adminRoutes.loc.sales.giftCards },
      { label: "Gift certificates", href: adminRoutes.loc.sales.giftCertificates, keywords: "gifted membership day pass present redeem" },
      { label: "Sales report", href: adminRoutes.loc.sales.report },
    ],
  },
  {
    key: "marketing",
    label: "Marketing",
    icon: "megaphone",
    group: "business",
    href: adminRoutes.loc.marketing.root,
    root: adminRoutes.loc.marketing.root,
    items: [
      { label: "Overview", href: adminRoutes.loc.marketing.root, exact: true },
      { label: "Visitors", href: adminRoutes.loc.marketing.visitors, keywords: "leads prospects" },
      { label: "Messaging", href: adminRoutes.loc.marketing.messaging, keywords: "send email text sms campaign" },
      { label: "Inbox", href: adminRoutes.loc.marketing.inbox, keywords: "replies conversations" },
      { label: "Templates", href: adminRoutes.loc.marketing.templates, keywords: "welcome system messages wording" },
      { label: "Automations", href: adminRoutes.loc.marketing.automations, keywords: "flows drip" },
      { label: "Referrals", href: adminRoutes.loc.marketing.referrals },
      { label: "Signup forms", href: adminRoutes.loc.marketing.signupForms, keywords: "join enroll" },
      { label: "Marketing settings", href: adminRoutes.loc.marketing.settings, keywords: "quo phone number sender" },
    ],
  },

  // ── Support & setup ─────────────────────────────────────────────────────
  {
    key: "troubleshoot",
    label: "Troubleshoot",
    icon: "wrench",
    group: "setup",
    href: adminRoutes.loc.troubleshoot,
    items: [
      { label: "Bays & remote", href: adminRoutes.loc.troubleshoot, exact: true, keywords: "restart pc simulator fix" },
      { label: "Bay alerts", href: adminRoutes.loc.bayAlerts },
    ],
    keywords: "help fix",
  },
  {
    key: "settings",
    label: "Location settings",
    icon: "settings",
    group: "setup",
    href: adminRoutes.loc.settings.details,
    root: (slug: string) => `${adminRoutes.loc.root(slug)}/settings`,
    items: [
      { label: "Details", href: adminRoutes.loc.settings.details, exact: true, keywords: "address name" },
      { label: "Hours", href: adminRoutes.loc.settings.hours, keywords: "open close" },
      { label: "Bay kiosk", href: adminRoutes.loc.settings.bayApp, keywords: "tablet" },
      { label: "Kisi doors", href: adminRoutes.loc.settings.kisi, keywords: "door access lock" },
      { label: "Communications", href: adminRoutes.loc.settings.comms, keywords: "email sms sender" },
      { label: "Tax", href: adminRoutes.loc.settings.tax, keywords: "sales tax surcharge" },
      { label: "Admins", href: adminRoutes.loc.settings.admins, keywords: "staff team" },
    ],
  },
];

/** Which count a menu item shows next to its name (components/admin/AdminSidebar, services/admin-alerts.service). */
export type OrgNavAlert = "general" | "surveys" | "cancellations" | "unauthorizedPlayers";
export type OrgNavSubItem = { label: string; href: string; exact?: boolean; alert?: OrgNavAlert; keywords?: string };
export type OrgNavItem = {
  label: string;
  /** With `items`, the page the row's section opens on (its first page). */
  href: string;
  icon: NavIcon;
  /** Which group of the company menu the page sits in (see ORG_NAV_GROUPS). */
  group: NavGroupKey;
  exact?: boolean;
  /** With `items`, the row opens a section in the menu instead of a page. */
  items?: OrgNavSubItem[];
  keywords?: string;
};

/** Groups of the company menu, in the order they are shown. */
export const ORG_NAV_GROUPS: NavGroup[] = [
  { key: "home", label: "" },
  { key: "activity", label: "Activity" },
  { key: "members", label: "Members" },
  { key: "programs", label: "Programs" },
  { key: "setup", label: "Setup" },
];

/** Company-level navigation (every location together; not tied to one). */
export const ORG_NAV: OrgNavItem[] = [
  { label: "Overview", href: adminRoutes.home(), icon: "dashboard", group: "home", exact: true, keywords: "home summary revenue" },

  {
    label: "Notifications",
    href: adminRoutes.notifications(),
    icon: "bell",
    group: "activity",
    // Everything that asks for someone's attention. Each page counts what is still waiting on it.
    items: [
      { label: "General", href: adminRoutes.notifications(), exact: true, alert: "general", keywords: "alerts unread clear" },
      { label: "Surveys", href: adminRoutes.surveys(), alert: "surveys", keywords: "bay kiosk cleaning left behind damage feedback" },
      { label: "Cancellation requests", href: adminRoutes.cancellations(), alert: "cancellations", keywords: "cancel quit leaving" },
      { label: "Unauthorized players", href: adminRoutes.unauthorizedPlayers(), alert: "unauthorizedPlayers", keywords: "guests not paid" },
    ],
    keywords: "alerts waiting",
  },
  { label: "Tasks", href: adminRoutes.tasks(), icon: "check-square", group: "activity", keywords: "to do" },
  { label: "Inbox", href: adminRoutes.inbox(), icon: "inbox", group: "activity", keywords: "replies texts conversations" },

  { label: "Members", href: adminRoutes.members(), icon: "users", group: "members", keywords: "find search people all locations" },
  { label: "Check-ins", href: adminRoutes.checkIns(), icon: "log-in", group: "members", keywords: "check ins visits door unlock" },
  { label: "Door access", href: adminRoutes.doorAccess(), icon: "door-open", group: "members", keywords: "kisi lock" },

  { label: "Messaging", href: adminRoutes.messaging(), icon: "megaphone", group: "programs", keywords: "send email text sms opt out" },
  { label: "League", href: adminRoutes.league(), icon: "trophy", group: "programs", keywords: "scores standings" },
  { label: "Mobile app", href: adminRoutes.mobileApp(), icon: "smartphone", group: "programs", keywords: "ios android push" },

  { label: "Locations", href: adminRoutes.locations(), icon: "map-pin", group: "setup", exact: true, keywords: "clubs sites" },
  { label: "Admins", href: adminRoutes.admins(), icon: "shield", group: "setup", keywords: "staff team roles permissions" },
  { label: "Bay kiosk app", href: adminRoutes.bayApp(), icon: "app-window", group: "setup", keywords: "tablet installer" },
  { label: "Settings", href: adminRoutes.settings(), icon: "settings", group: "setup", keywords: "organization email sms audit log health" },
];

/** Sections shown in the mobile bottom tab bar when inside a location. */
export const MOBILE_TAB_SECTION_KEYS = ["dashboard", "scheduling", "members", "billing"] as const;

/* ────────────────────────────────────────────────────────────────────────── */
/* Helpers                                                                   */
/* ────────────────────────────────────────────────────────────────────────── */

/** Extract the location slug from an admin pathname, if any. */
export function slugFromPathname(pathname: string | null | undefined): string | null {
  const m = pathname?.match(/^\/admin\/locations\/([^/]+)/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

export function isPathActive(pathname: string | null, href: string, exact = false): boolean {
  if (!pathname) return false;
  if (exact) return pathname === href;
  return pathname === href || pathname.startsWith(href + "/");
}

/** Is the page somewhere inside this section of the location menu? */
export function isSectionActive(pathname: string | null, section: NavSection, slug: string): boolean {
  if (!section.items.length) return isPathActive(pathname, section.href(slug));
  if (section.items.some((i) => isPathActive(pathname, i.href(slug), i.exact))) return true;
  return section.root ? isPathActive(pathname, section.root(slug)) : false;
}

/** The section of the location menu the page is in, if any. */
export function activeSectionKey(pathname: string | null, slug: string): string | null {
  return LOCATION_NAV.find((s) => isSectionActive(pathname, s, slug))?.key ?? null;
}

/** Human-readable labels for URL segments (used by breadcrumbs). */
export const SEGMENT_LABELS: Record<string, string> = {
  admin: "Admin",
  locations: "Locations",
  dashboard: "Dashboard",
  troubleshoot: "Troubleshoot",
  "bay-alerts": "Bay alerts",
  scheduling: "Scheduling",
  bookings: "Bookings",
  bays: "Bays",
  notifications: "Notifications",
  maintenance: "Maintenance",
  members: "Members",
  list: "List",
  alerts: "Alerts",
  new: "New",
  memberships: "Memberships",
  documents: "Documents",
  attendance: "Attendance",
  tags: "Tags",
  "custom-fields": "Custom fields",
  billing: "Billing",
  today: "Today",
  payments: "Payments",
  recurring: "Recurring",
  discounts: "Discounts",
  accounting: "Accounting",
  marketing: "Marketing",
  visitors: "Visitors",
  messaging: "Messaging",
  compose: "Compose",
  templates: "Templates",
  automations: "Automations",
  referrals: "Referrals",
  "signup-forms": "Signup forms",
  settings: "Settings",
  hours: "Hours",
  "bay-app": "Bay kiosk",
  kisi: "Kisi doors",
  comms: "Communications",
  tax: "Tax",
  admins: "Admins",
  franchise: "Franchise",
  tasks: "Tasks",
  "audit-log": "Audit log",
  health: "Integration health",
  migration: "Migration",
  "churn-model": "Churn model",
  "check-ins": "Check-ins",
  "unauthorized-players": "Unauthorized players",
  surveys: "Surveys",
  cancellations: "Cancellation requests",
  analytics: "Analytics",
  "door-access": "Door access",
  sales: "Sales",
  products: "Products",
  "gift-cards": "Gift cards",
  "gift-certificates": "Gift certificates",
  report: "Report",
  inbox: "Inbox",
  invoices: "Invoices",
  import: "Import",
  merge: "Merge duplicates",
  email: "Email",
  family: "Family",
  notes: "Notes",
};

export function labelForSegment(seg: string): string {
  return SEGMENT_LABELS[seg] ?? seg.replace(/[-_]+/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());
}

/**
 * Flatten every route in this file into concrete sample paths. Used by the
 * build-time verifier and by tests. Dynamic params get placeholder values.
 */
export function enumerateRoutePaths(): string[] {
  const SLUG = "__slug__";
  const ID = "__id__";
  const out = new Set<string>();

  const visit = (node: unknown) => {
    if (typeof node === "function") {
      const fn = node as (...a: string[]) => string;
      // Most routes take (slug) or (); a few take (slug, id) or (id).
      try {
        if (fn.length >= 3) {
          for (const tab of MEMBER_PROFILE_TABS) out.add(fn(SLUG, ID, tab));
        } else {
          out.add(fn(SLUG, ID));
        }
      } catch {
        out.add(fn(SLUG));
      }
      return;
    }
    if (node && typeof node === "object") {
      for (const v of Object.values(node as Record<string, unknown>)) visit(v);
    }
  };
  visit(adminRoutes);

  for (const s of LOCATION_NAV) {
    out.add(s.href(SLUG));
    for (const i of s.items) out.add(i.href(SLUG));
  }
  for (const o of ORG_NAV) {
    out.add(o.href);
    for (const i of o.items ?? []) out.add(i.href);
  }

  return [...out].sort();
}
