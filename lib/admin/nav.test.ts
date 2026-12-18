import { describe, expect, it } from "vitest";
import {
  activeSectionKey,
  adminRoutes,
  LOCATION_NAV,
  LOCATION_NAV_GROUPS,
  MOBILE_TAB_SECTION_KEYS,
  ORG_NAV,
  ORG_NAV_GROUPS,
} from "./routes";
import { buildNavSearchIndex, COMPANY_SCOPE, groupNavResults, searchNav } from "./nav-search";

const LOCATIONS = [
  { name: "Tee24 Louisville", slug: "louisville" },
  { name: "Tee24 Clarksville", slug: "clarksville" },
];

describe("admin menu structure", () => {
  it("puts every location section in a group that is shown", () => {
    const groups = new Set(LOCATION_NAV_GROUPS.map((g) => g.key));
    for (const s of LOCATION_NAV) expect(groups.has(s.group), `${s.label} → ${s.group}`).toBe(true);
    for (const g of LOCATION_NAV_GROUPS) expect(LOCATION_NAV.some((s) => s.group === g.key), g.label).toBe(true);
  });

  it("puts every company page in a group that is shown", () => {
    const groups = new Set(ORG_NAV_GROUPS.map((g) => g.key));
    for (const i of ORG_NAV) expect(groups.has(i.group), `${i.label} → ${i.group}`).toBe(true);
    for (const g of ORG_NAV_GROUPS) expect(ORG_NAV.some((i) => i.group === g.key), g.key).toBe(true);
  });

  it("never lists the same page twice in one menu", () => {
    const loc = LOCATION_NAV.flatMap((s) => (s.items.length ? s.items.map((i) => i.href("x")) : [s.href("x")]));
    expect(new Set(loc).size).toBe(loc.length);
    const org = ORG_NAV.flatMap((i) => (i.items?.length ? i.items.map((sub) => sub.href) : [i.href]));
    expect(new Set(org).size).toBe(org.length);
  });

  it("never repeats a label inside a section or in the company menu", () => {
    for (const s of LOCATION_NAV) {
      const labels = s.items.map((i) => i.label);
      expect(new Set(labels).size, s.label).toBe(labels.length);
    }
    const org = ORG_NAV.flatMap((i) => [i.label, ...(i.items ?? []).map((sub) => sub.label)]);
    expect(new Set(org).size).toBe(org.length);
  });

  it("opens a section on one of its own pages", () => {
    for (const s of LOCATION_NAV) {
      if (!s.items.length) continue;
      expect(s.items.some((i) => i.href("x") === s.href("x")), s.label).toBe(true);
    }
    for (const o of ORG_NAV) {
      if (!o.items?.length) continue;
      expect(o.items.some((sub) => sub.href === o.href), o.label).toBe(true);
    }
  });

  it("keeps everything that counts what is waiting under Notifications, once each", () => {
    const notifications = ORG_NAV.find((i) => i.href === adminRoutes.notifications());
    expect(notifications?.items?.map((sub) => sub.alert)).toEqual(["general", "surveys", "cancellations", "unauthorizedPlayers"]);
    expect(notifications?.items?.map((sub) => sub.href)).toEqual([
      adminRoutes.notifications(),
      adminRoutes.surveys(),
      adminRoutes.cancellations(),
      adminRoutes.unauthorizedPlayers(),
    ]);
    const counted = ORG_NAV.flatMap((i) => i.items ?? []).filter((sub) => sub.alert);
    expect(counted.length).toBe(4);
  });

  it("has a section for every mobile tab", () => {
    for (const key of MOBILE_TAB_SECTION_KEYS) expect(LOCATION_NAV.some((s) => s.key === key), key).toBe(true);
  });

  it("knows which section a page is in", () => {
    expect(activeSectionKey(adminRoutes.loc.scheduling.bookings("x"), "x")).toBe("scheduling");
    expect(activeSectionKey(adminRoutes.loc.billing.root("x"), "x")).toBe("billing");
    expect(activeSectionKey(adminRoutes.loc.billing.payments("x"), "x")).toBe("billing");
    expect(activeSectionKey(adminRoutes.loc.sales.root("x"), "x")).toBe("sales");
    expect(activeSectionKey(adminRoutes.loc.bayAlerts("x"), "x")).toBe("troubleshoot");
    expect(activeSectionKey(adminRoutes.loc.settings.hours("x"), "x")).toBe("settings");
    expect(activeSectionKey(adminRoutes.loc.dashboard("x"), "x")).toBe("dashboard");
    // A page with no menu entry of its own (a member's profile) still belongs to its section.
    expect(activeSectionKey(`${adminRoutes.loc.members.root("x")}/abc123`, "x")).toBe("members");
    // Another location's page is not in this location's menu.
    expect(activeSectionKey(adminRoutes.loc.billing.payments("y"), "x")).toBeNull();
    expect(activeSectionKey(adminRoutes.tasks(), "x")).toBeNull();
  });
});

describe("menu search", () => {
  const index = buildNavSearchIndex(LOCATIONS);

  it("holds every menu page once per location, plus the company pages", () => {
    const perLocation = LOCATION_NAV.reduce((n, s) => n + Math.max(1, s.items.length), 0);
    const company = ORG_NAV.reduce((n, i) => n + Math.max(1, i.items?.length ?? 0), 0);
    expect(index.length).toBe(perLocation * LOCATIONS.length + company);
    expect(new Set(index.map((e) => e.href)).size).toBe(index.length);
  });

  it("finds a page from the start of its name, the current location first", () => {
    const found = searchNav(index, "pay", { currentSlug: "clarksville" });
    expect(found.map((e) => e.href)).toEqual([
      adminRoutes.loc.billing.payments("clarksville"),
      adminRoutes.loc.billing.payments("louisville"),
    ]);
  });

  it("finds a page by another word for it", () => {
    expect(searchNav(index, "waivers", { currentSlug: "louisville" })[0].href).toBe(adminRoutes.loc.members.documents("louisville"));
    expect(searchNav(index, "leads", { currentSlug: "louisville" })[0].href).toBe(adminRoutes.loc.marketing.visitors("louisville"));
    expect(searchNav(index, "staff", { currentSlug: null })[0].href).toBe(adminRoutes.admins());
  });

  it("opens a section's first page when the section is typed", () => {
    expect(searchNav(index, "billing", { currentSlug: "louisville" })[0].href).toBe(adminRoutes.loc.billing.root("louisville"));
    expect(searchNav(index, "sched", { currentSlug: "louisville" })[0].href).toBe(adminRoutes.loc.scheduling.bookings("louisville"));
  });

  it("finds the pages under Notifications, and General when Notifications is typed", () => {
    expect(searchNav(index, "notifications", { currentSlug: null })[0].href).toBe(adminRoutes.notifications());
    const surveys = searchNav(index, "surveys", { currentSlug: "louisville" })[0];
    expect([surveys.href, surveys.context, surveys.scope]).toEqual([adminRoutes.surveys(), "Notifications", COMPANY_SCOPE]);
    expect(searchNav(index, "unauth", { currentSlug: "louisville" })[0].href).toBe(adminRoutes.unauthorizedPlayers());
    // The location's own page first, the company-wide one after it.
    expect(searchNav(index, "cancellation", { currentSlug: "louisville" }).map((e) => e.href).slice(0, 2)).toEqual([
      adminRoutes.loc.cancellations("louisville"),
      adminRoutes.cancellations(),
    ]);
  });

  it("needs every word typed, in any order, and ignores case and punctuation", () => {
    const found = searchNav(index, "  CLARKSVILLE gift-cards ", { currentSlug: "louisville" });
    expect(found.map((e) => e.href)).toEqual([adminRoutes.loc.sales.giftCards("clarksville")]);
    expect(searchNav(index, "gift zzz", { currentSlug: "louisville" })).toEqual([]);
  });

  it("finds gift certificates under Members as well as Sales", () => {
    const members = LOCATION_NAV.find((s) => s.key === "members")!;
    expect(members.items.map((i) => i.label)).toContain("Gift certificates");
    expect(activeSectionKey(adminRoutes.loc.members.giftCertificates("louisville"), "louisville")).toBe("members");
    const found = searchNav(index, "louisville gift certificates", { currentSlug: "louisville" });
    expect(found.map((e) => `${e.context}:${e.href}`)).toEqual([
      `Members:${adminRoutes.loc.members.giftCertificates("louisville")}`,
      `Sales:${adminRoutes.loc.sales.giftCertificates("louisville")}`,
    ]);
  });

  it("tells same-named pages apart by where they live", () => {
    const found = searchNav(index, "inbox", { currentSlug: "louisville" });
    expect(found.map((e) => `${e.scope}/${e.context}`)).toEqual([
      "Tee24 Louisville/Marketing",
      `${COMPANY_SCOPE}/`,
      "Tee24 Clarksville/Marketing",
    ]);
  });

  it("lists everything in menu order when nothing is typed, the current location first", () => {
    const all = searchNav(index, "", { currentSlug: "clarksville" });
    expect(all.length).toBe(index.length);
    expect(all[0].href).toBe(adminRoutes.loc.dashboard("clarksville"));
    expect(groupNavResults(all).map((g) => g.scope)).toEqual(["Tee24 Clarksville", COMPANY_SCOPE, "Tee24 Louisville"]);
  });

  it("respects a limit", () => {
    expect(searchNav(index, "s", { currentSlug: "louisville", limit: 5 }).length).toBe(5);
  });
});
