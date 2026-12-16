/**
 * Menu search ("jump to a page"): every page in the admin menu as one flat list
 * that can be filtered by what someone types.
 *
 * Built from the same LOCATION_NAV / ORG_NAV the sidebar renders, so a page can
 * never be in the menu but missing from search (or the other way round).
 * Client-safe: no server-only imports.
 */
import { LOCATION_NAV, ORG_NAV, type NavIcon } from "./routes";

export type NavSearchLocation = { name: string; slug: string };

export type NavSearchEntry = {
  /** Unique: the page's URL. */
  href: string;
  label: string;
  icon: NavIcon;
  /** The menu section the page sits in, shown beside the label ("Billing"); empty for a top-level page. */
  context: string;
  /** Heading the entry is listed under: a location's name, or "Company". */
  scope: string;
  /** The location the page belongs to; null for a company page. */
  locationSlug: string | null;
  /** Lower-cased text the entry is matched against. */
  haystack: string;
  /** For the page a menu section opens on: the section's name, so typing "billing" finds Billing's first page. */
  landingFor?: string;
};

export const COMPANY_SCOPE = "Company";

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9&]+/g, " ").trim();

/** Every page in the menu: each location's pages, then the company pages. */
export function buildNavSearchIndex(locations: NavSearchLocation[]): NavSearchEntry[] {
  const out: NavSearchEntry[] = [];
  for (const loc of locations) {
    for (const section of LOCATION_NAV) {
      if (!section.items.length) {
        out.push({
          href: section.href(loc.slug),
          label: section.label,
          icon: section.icon,
          context: "",
          scope: loc.name,
          locationSlug: loc.slug,
          haystack: norm(`${section.label} ${section.keywords ?? ""} ${loc.name}`),
        });
        continue;
      }
      for (const item of section.items) {
        out.push({
          href: item.href(loc.slug),
          label: item.label,
          icon: section.icon,
          context: section.label,
          scope: loc.name,
          locationSlug: loc.slug,
          haystack: norm(`${item.label} ${section.label} ${item.keywords ?? ""} ${section.keywords ?? ""} ${loc.name}`),
          landingFor: item.href(loc.slug) === section.href(loc.slug) ? norm(section.label) : undefined,
        });
      }
    }
  }
  for (const item of ORG_NAV) {
    for (const sub of item.items ?? []) {
      out.push({
        href: sub.href,
        label: sub.label,
        icon: item.icon,
        context: item.label,
        scope: COMPANY_SCOPE,
        locationSlug: null,
        haystack: norm(`${sub.label} ${item.label} ${sub.keywords ?? ""} ${item.keywords ?? ""} company organization all locations`),
        landingFor: sub.href === item.href ? norm(item.label) : undefined,
      });
    }
    if (item.items?.length) continue;
    out.push({
      href: item.href,
      label: item.label,
      icon: item.icon,
      context: "",
      scope: COMPANY_SCOPE,
      locationSlug: null,
      haystack: norm(`${item.label} ${item.keywords ?? ""} company organization all locations`),
    });
  }
  return out;
}

/** How well an entry answers the query; 0 means it doesn't. Every word typed has to be found. */
function score(entry: NavSearchEntry, words: string[], phrase: string): number {
  const label = norm(entry.label);
  let total = 0;
  for (const w of words) {
    if (!entry.haystack.includes(w)) return 0;
    if (label.startsWith(w)) total += 6;
    else if (label.split(" ").some((part) => part.startsWith(w))) total += 4;
    else if (label.includes(w)) total += 3;
    else if (entry.haystack.split(" ").some((part) => part.startsWith(w))) total += 2;
    else total += 1;
  }
  if (label === phrase) total += 10;
  else if (label.startsWith(phrase)) total += 5;
  // Typing a section's name means "take me to that section": its first page beats
  // pages that merely have the word in their name ("billing" → Billing, not Billing settings).
  // The whole name wins even over a page called exactly that elsewhere ("notifications" →
  // Notifications, ahead of Scheduling's Notifications page).
  if (entry.landingFor === phrase) total += 18;
  else if (entry.landingFor?.startsWith(phrase)) total += 12;
  return total;
}

/**
 * The pages matching what was typed, best first. Pages of the location the
 * person is working in come ahead of the same page at another location, and
 * company pages ahead of those. With nothing typed, everything is returned in
 * menu order, the current location first.
 */
export function searchNav(
  index: NavSearchEntry[],
  query: string,
  opts: { currentSlug?: string | null; limit?: number } = {},
): NavSearchEntry[] {
  const phrase = norm(query);
  const words = phrase.split(" ").filter(Boolean);
  // 0 = the location being worked in, 1 = company, 2 = another location.
  const near = (e: NavSearchEntry) => (e.locationSlug && e.locationSlug === opts.currentSlug ? 0 : e.locationSlug === null ? 1 : 2);
  const ranked = index
    .map((entry, order) => ({ entry, order, s: words.length ? score(entry, words, phrase) : 1 }))
    .filter((r) => r.s > 0)
    .sort((a, b) => (words.length ? b.s - a.s : 0) || near(a.entry) - near(b.entry) || a.order - b.order)
    .map((r) => r.entry);
  return opts.limit ? ranked.slice(0, opts.limit) : ranked;
}

/** Results under their headings (a location's name or "Company"), keeping the ranked order. */
export function groupNavResults(results: NavSearchEntry[]): Array<{ scope: string; entries: NavSearchEntry[] }> {
  const groups: Array<{ scope: string; entries: NavSearchEntry[] }> = [];
  for (const r of results) {
    const g = groups.find((x) => x.scope === r.scope);
    if (g) g.entries.push(r);
    else groups.push({ scope: r.scope, entries: [r] });
  }
  return groups;
}
