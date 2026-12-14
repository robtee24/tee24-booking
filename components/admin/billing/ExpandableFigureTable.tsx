"use client";

import { Fragment, useState } from "react";
import { ChevronRight } from "lucide-react";

export type FigureLine = { key: string; label: string; hint?: string; cells: string[] };
export type FigureRow = FigureLine & {
  /** The same money broken down further. The row opens to show these. */
  children?: FigureLine[];
};

/**
 * A table of figures where a row can be opened to show what it is made of
 * (for example "Additional guests" by where the guest was added).
 * Everything arrives already formatted, so the server decides the wording.
 */
export function ExpandableFigureTable({ head, rows, foot }: { head: string[]; rows: FigureRow[]; foot?: string[] }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const side = (i: number) => (i === 0 ? "pr-3 text-left" : "px-3 text-right tabular-nums");

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-apple-sm">
        <thead>
          <tr className="border-b border-apple-divider text-apple-xs uppercase tracking-wide text-apple-text-tertiary">
            {head.map((h, i) => <th key={h} className={`whitespace-nowrap py-2 font-medium ${side(i)}`}>{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-apple-divider">
          {rows.map((r) => {
            const expandable = Boolean(r.children?.length);
            const isOpen = expandable && open.has(r.key);
            return (
              <Fragment key={r.key}>
                <tr className="align-top">
                  <td className={`py-2.5 ${side(0)}`}>
                    {expandable ? (
                      <button
                        type="button"
                        onClick={() => toggle(r.key)}
                        aria-expanded={isOpen}
                        className="-ml-1 inline-flex items-center gap-1 rounded-apple-sm px-1 text-left text-apple-text hover:text-apple-blue focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-apple-blue/30"
                      >
                        <ChevronRight aria-hidden className={`h-3.5 w-3.5 shrink-0 text-apple-text-tertiary transition-transform ${isOpen ? "rotate-90" : ""}`} />
                        <span>{r.label}</span>
                        <span className="ml-1 text-apple-xs text-apple-text-tertiary">{isOpen ? "Hide breakdown" : "Show breakdown"}</span>
                      </button>
                    ) : (
                      <span className="text-apple-text">{r.label}</span>
                    )}
                    {r.hint && <div className="text-apple-xs text-apple-text-tertiary">{r.hint}</div>}
                  </td>
                  {r.cells.map((c, i) => <td key={i} className={`py-2.5 text-apple-text-secondary ${side(i + 1)}`}>{c}</td>)}
                </tr>
                {isOpen &&
                  r.children!.map((c) => (
                    <tr key={`${r.key}:${c.key}`} className="bg-apple-fill-secondary/40 align-top">
                      <td className="py-2 pl-6 pr-3 text-left">
                        <span className="text-apple-text-secondary">{c.label}</span>
                        {c.hint && <div className="text-apple-xs text-apple-text-tertiary">{c.hint}</div>}
                      </td>
                      {c.cells.map((v, i) => <td key={i} className={`py-2 text-apple-text-secondary ${side(i + 1)}`}>{v}</td>)}
                    </tr>
                  ))}
              </Fragment>
            );
          })}
        </tbody>
        {foot && (
          <tfoot>
            <tr className="border-t border-apple-border">
              {foot.map((v, i) => <td key={i} className={`py-2.5 font-semibold text-apple-text ${side(i)}`}>{v}</td>)}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
