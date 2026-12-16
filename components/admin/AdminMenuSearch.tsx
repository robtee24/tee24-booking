"use client";

/**
 * "Find a page": type a few letters, press Enter, and you're on the page,
 * without knowing which menu it lives under. Opens from the header button or
 * with ⌘K / Ctrl+K. It finds pages in the menu, not people or bookings.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import React from "react";
import { Search, X } from "lucide-react";
import { adminRoutes } from "@/lib/admin/routes";
import { buildNavSearchIndex, groupNavResults, searchNav, type NavSearchEntry } from "@/lib/admin/nav-search";
import { NavIcon } from "./NavIcon";
import { FOCUS_RING } from "./AdminSidebar";
import { cn } from "@/lib/utils";

type SearchLocation = { name: string; slug: string };

const noSubscription = () => () => {};

export function AdminMenuSearch({
  locations,
  currentSlug,
  pathname,
}: {
  locations: SearchLocation[];
  /** The location being worked in; its pages are listed first. */
  currentSlug: string | null;
  pathname: string;
}) {
  // Opening is tied to the page, so going anywhere closes the dialog.
  const [openAt, setOpenAt] = React.useState<string | null>(null);
  const open = openAt === pathname;
  const dialogRef = React.useRef<HTMLDialogElement>(null);
  const pathRef = React.useRef(pathname);
  React.useEffect(() => {
    pathRef.current = pathname;
  }, [pathname]);

  // ⌘ on Apple keyboards, Ctrl elsewhere. Unknown on the server, so the hint appears once known.
  const isApple = React.useSyncExternalStore<boolean | null>(
    noSubscription,
    () => /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent),
    () => null
  );

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpenAt((cur) => (cur === pathRef.current ? null : pathRef.current));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The native dialog keeps focus inside, closes on Esc and puts focus back on the button afterwards.
  React.useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  const close = () => setOpenAt(null);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpenAt(pathname)}
        aria-haspopup="dialog"
        aria-keyshortcuts="Meta+K Control+K"
        className={cn(
          "flex h-11 w-11 shrink-0 items-center justify-center gap-2 rounded-apple-sm text-dark-600 transition-colors duration-150 hover:bg-dark-100 hover:text-dark-900",
          "md:h-9 md:w-60 md:justify-start md:border md:border-dark-200 md:bg-white md:px-3 md:text-apple-sm md:hover:border-dark-400 md:hover:bg-white",
          FOCUS_RING
        )}
      >
        <Search className="h-5 w-5 shrink-0 md:h-4 md:w-4" aria-hidden />
        <span className="sr-only md:not-sr-only md:flex-1 md:text-left">Find a page</span>
        {isApple !== null && (
          <kbd className="hidden rounded border border-dark-200 bg-dark-50 px-1.5 font-sans text-[11px] font-medium text-dark-600 md:inline" aria-hidden>
            {isApple ? "⌘K" : "Ctrl K"}
          </kbd>
        )}
      </button>

      <dialog
        ref={dialogRef}
        aria-label="Find a page"
        onClose={close}
        onClick={(e) => {
          if (e.target === e.currentTarget) close(); // a click on the dimmed area outside the box
        }}
        className="mx-auto mb-auto mt-[4vh] w-[min(94vw,560px)] max-w-none overflow-hidden rounded-apple bg-white p-0 text-dark-900 shadow-apple-lg backdrop:bg-black/30 backdrop:backdrop-blur-sm sm:mt-[12vh]"
      >
        {open && <SearchBody locations={locations} currentSlug={currentSlug} onDone={close} />}
      </dialog>
    </>
  );
}

function SearchBody({
  locations,
  currentSlug,
  onDone,
}: {
  locations: SearchLocation[];
  currentSlug: string | null;
  onDone: () => void;
}) {
  const router = useRouter();
  const uid = React.useId();
  const listRef = React.useRef<HTMLDivElement>(null);
  const [query, setQuery] = React.useState("");
  const [picked, setPicked] = React.useState(0);

  const index = React.useMemo(() => buildNavSearchIndex(locations), [locations]);
  const typed = query.trim().length > 0;
  const groups = React.useMemo(() => {
    const found = searchNav(index, query, { currentSlug, limit: typed ? 30 : undefined });
    // Before anything is typed, list where you are: this location and the company pages.
    const shown = typed || !currentSlug ? found : found.filter((e) => e.locationSlug === null || e.locationSlug === currentSlug);
    return groupNavResults(shown);
  }, [index, query, typed, currentSlug]);
  const flat = React.useMemo(() => groups.flatMap((g) => g.entries), [groups]);
  const active = flat[Math.min(picked, flat.length - 1)] as NavSearchEntry | undefined;
  const optionId = (e: NavSearchEntry) => `${uid}-${flat.indexOf(e)}`;

  React.useEffect(() => {
    if (active) listRef.current?.querySelector(`[data-href="${CSS.escape(active.href)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const go = (entry: NavSearchEntry) => {
    onDone();
    router.push(entry.href);
  };

  const peopleHref = currentSlug ? adminRoutes.loc.members.list(currentSlug) : adminRoutes.members();

  return (
    <div className="flex max-h-[min(80vh,560px)] flex-col">
      <div className="flex items-center gap-3 border-b border-dark-200 px-4">
        <Search className="h-5 w-5 shrink-0 text-dark-500" aria-hidden />
        <input
          autoFocus
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={`${uid}-list`}
          aria-activedescendant={active ? optionId(active) : undefined}
          aria-autocomplete="list"
          aria-label="Find a page"
          placeholder="Type a page name, like payments or hours"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPicked(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (!flat.length) return;
              const at = Math.min(picked, flat.length - 1);
              setPicked((at + (e.key === "ArrowDown" ? 1 : flat.length - 1)) % flat.length);
            } else if (e.key === "Enter" && active) {
              e.preventDefault();
              go(active);
            }
          }}
          className="h-14 min-w-0 flex-1 bg-transparent text-[16px] text-dark-900 placeholder:text-dark-500 focus:outline-none focus-visible:shadow-none"
        />
        <button
          type="button"
          onClick={onDone}
          className={cn(
            "-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-apple-sm text-dark-600 hover:bg-dark-100",
            "sm:mr-0 sm:h-auto sm:w-auto sm:rounded sm:border sm:border-dark-200 sm:px-2 sm:py-1 sm:text-[11px] sm:font-medium",
            FOCUS_RING
          )}
        >
          {/* A keyboard hint where there is a keyboard, a plain close button on a phone. */}
          <X className="h-5 w-5 sm:hidden" aria-hidden />
          <span className="hidden sm:inline" aria-hidden>Esc</span>
          <span className="sr-only">Close</span>
        </button>
      </div>

      <div ref={listRef} id={`${uid}-list`} role="listbox" aria-label="Pages" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
        {flat.length === 0 && (
          <div className="px-3 py-8 text-center text-apple-sm text-dark-600" role="status">
            <p className="font-medium text-dark-900">No page matches “{query.trim()}”.</p>
            <p className="mt-1">
              This finds pages in the menu. Looking for a person?{" "}
              <Link href={peopleHref} onClick={onDone} className="font-semibold text-brand-700 underline underline-offset-2">
                Open Members
              </Link>
            </p>
          </div>
        )}
        {groups.map((group) => (
          <div key={group.scope} role="group" aria-label={group.scope}>
            <div className="px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-dark-500" aria-hidden>
              {group.scope}
            </div>
            {group.entries.map((entry) => {
              const selected = entry === active;
              return (
                <Link
                  key={entry.href}
                  id={optionId(entry)}
                  data-href={entry.href}
                  href={entry.href}
                  role="option"
                  aria-selected={selected}
                  tabIndex={-1}
                  onClick={onDone}
                  onMouseMove={() => {
                    const i = flat.indexOf(entry);
                    if (i !== picked) setPicked(i);
                  }}
                  className={cn(
                    "flex min-h-11 items-center gap-3 rounded-apple-sm px-3 text-[14px]",
                    selected ? "bg-brand-50 text-brand-800" : "text-dark-700"
                  )}
                >
                  <NavIcon name={entry.icon} className={cn("h-[18px] w-[18px] shrink-0", selected ? "text-brand-700" : "text-dark-500")} />
                  <span className={cn("min-w-0 truncate", selected && "font-semibold")}>{entry.label}</span>
                  {entry.context && <span className={cn("ml-auto shrink-0 text-apple-sm", selected ? "text-brand-800" : "text-dark-500")}>{entry.context}</span>}
                </Link>
              );
            })}
          </div>
        ))}
      </div>

      <div className="hidden items-center gap-4 border-t border-dark-200 px-4 py-2 text-apple-xs text-dark-600 sm:flex" aria-hidden>
        <span><Key>↑</Key> <Key>↓</Key> to move</span>
        <span><Key>Enter</Key> to open</span>
        <span><Key>Esc</Key> to close</span>
      </div>
    </div>
  );
}

function Key({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-dark-200 bg-dark-50 px-1 font-sans text-[11px] font-medium text-dark-700">{children}</kbd>;
}
