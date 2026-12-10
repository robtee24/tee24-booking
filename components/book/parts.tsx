"use client";
import React from "react";
import { AlertTriangle, Check, Info, Minus, Plus } from "lucide-react";

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export function Section({ title, subtitle, icon, className, children }: { title?: string; subtitle?: string; icon?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <section className={cx("rounded-2xl border border-apple-border bg-white p-4 shadow-apple sm:p-5", className)}>
      {title && (
        <h2 className="flex items-center gap-2 text-apple-base font-semibold text-apple-text">
          {icon && <span className="text-brand-600">{icon}</span>}
          {title}
        </h2>
      )}
      {subtitle && <p className="mt-1 text-apple-sm text-apple-text-secondary">{subtitle}</p>}
      {children}
    </section>
  );
}

export function StepDots({ steps, current, className }: { steps: string[]; current: number; className?: string }) {
  return (
    <ol className={cx("flex items-center gap-2", className)}>
      {steps.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={label} className="flex min-w-0 flex-1 flex-col gap-1.5" aria-current={active ? "step" : undefined}>
            <span className={cx("h-1.5 rounded-full", done || active ? "bg-brand-600" : "bg-apple-border")} />
            <span className={cx("flex items-center gap-1 truncate text-[11px] font-medium", active ? "text-apple-text" : done ? "text-brand-700" : "text-apple-text-tertiary")}>
              {done && <Check className="h-3 w-3 shrink-0" />}
              <span className="truncate">{label}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

const TONES = {
  info: "border-sky-200 bg-sky-50 text-sky-900",
  warn: "border-amber-200 bg-amber-50 text-amber-900",
  error: "border-red-200 bg-red-50 text-red-800",
} as const;

export function Notice({ tone, className, children }: { tone: keyof typeof TONES; className?: string; children: React.ReactNode }) {
  const Icon = tone === "info" ? Info : AlertTriangle;
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cx("flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-apple-sm", TONES[tone], className)}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Counter({ label, hint, value, max, onChange, badge }: { label: string; hint?: string; value: number; max: number; onChange: (n: number) => void; badge?: string }) {
  const btn = "flex h-10 w-10 items-center justify-center rounded-full border border-apple-border bg-white text-apple-text transition-colors hover:border-brand-400 disabled:opacity-30 disabled:hover:border-apple-border";
  return (
    <div className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-apple-sm font-medium text-apple-text">
          {label}
          {badge && <span className="rounded-full bg-brand-100 px-2 py-0.5 text-[11px] font-semibold text-brand-800">{badge}</span>}
        </p>
        {hint && <p className="mt-0.5 text-apple-xs text-apple-text-secondary">{hint}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <button type="button" className={btn} onClick={() => onChange(Math.max(0, value - 1))} disabled={value <= 0} aria-label={`Fewer ${label.toLowerCase()}`}>
          <Minus className="h-4 w-4" />
        </button>
        <span className="w-5 text-center text-apple-lg font-semibold tabular-nums text-apple-text" aria-live="polite">{value}</span>
        <button type="button" className={btn} onClick={() => onChange(Math.min(max, value + 1))} disabled={value >= max} aria-label={`More ${label.toLowerCase()}`}>
          <Plus className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options, className }: { value: T | null; onChange: (v: T) => void; options: { value: T; label: string }[]; className?: string }) {
  return (
    <div role="radiogroup" className={cx("grid gap-2", className)} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={active} onClick={() => onChange(o.value)}
            className={cx("rounded-xl border py-3 text-apple-sm font-semibold transition-colors", active ? "border-brand-600 bg-brand-600 text-white" : "border-apple-border bg-white text-apple-text hover:border-brand-300")}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
