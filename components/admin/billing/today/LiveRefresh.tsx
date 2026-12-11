"use client";

import React from "react";
import { useRouter } from "next/navigation";

/**
 * Keeps the Today page current: re-reads the figures every minute while the tab
 * is in view, and straight away when the tab is brought back. Past days are
 * finished, so they are not refreshed.
 */
export function LiveRefresh({ live, updatedLabel, everySeconds = 60 }: { live: boolean; updatedLabel: string; everySeconds?: number }) {
  const router = useRouter();
  React.useEffect(() => {
    if (!live) return;
    const tick = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const id = window.setInterval(tick, everySeconds * 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [live, everySeconds, router]);

  if (!live) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-apple-xs text-apple-text-secondary">
      <span className="relative flex h-2 w-2">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-apple-green opacity-60" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-apple-green" />
      </span>
      Live · updated {updatedLabel}
    </span>
  );
}
