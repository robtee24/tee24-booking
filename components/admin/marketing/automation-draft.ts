// Plain module (no "use client") so the server page can call draftFromAutomation().
// It used to live in AutomationBuilder.tsx, a client file, and the automation page crashed calling it.

// Step/trigger configs are free-form JSON bags interpreted per step kind by the runner.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Cfg = Record<string, any>;
export type StepDraft = { id: string; kind: string; config: Cfg };

export type AutomationDraft = {
  id?: string;
  name: string;
  description: string;
  trigger: string;
  triggerConfig: { planIds: string[]; tagId?: string; days?: number; exitOnCancel?: boolean };
  goalConfig: { kind: string; value?: string; tagId?: string } | null;
  active: boolean;
  maxSteps: number;
  steps: StepDraft[];
};

export const uid = () => Math.random().toString(36).slice(2, 10);

export function emptyDraft(): AutomationDraft {
  return { name: "", description: "", trigger: "member.created", triggerConfig: { planIds: [], exitOnCancel: true }, goalConfig: null, active: false, maxSteps: 50, steps: [] };
}

export type AutomationLike = { id: string; name: string; description?: string | null; trigger: string; triggerConfig?: unknown; goalConfig?: unknown; active: boolean; maxSteps?: number | null; steps?: { id?: string; order: number; kind: string; config?: unknown }[] };
const asCfg = (v: unknown): Cfg => (v && typeof v === "object" && !Array.isArray(v) ? (v as Cfg) : {});
export function draftFromAutomation(a: AutomationLike): AutomationDraft {
  const tc = asCfg(a.triggerConfig);
  const gc = asCfg(a.goalConfig);
  return {
    id: a.id,
    name: a.name,
    description: a.description ?? "",
    trigger: a.trigger,
    triggerConfig: { planIds: tc.planIds ?? [], tagId: tc.tagId, days: tc.days, exitOnCancel: tc.exitOnCancel ?? false },
    goalConfig: gc.kind ? (gc as AutomationDraft["goalConfig"]) : null,
    active: a.active,
    maxSteps: a.maxSteps ?? 50,
    steps: (a.steps ?? []).sort((x, y) => x.order - y.order).map((s) => ({ id: s.id ?? uid(), kind: s.kind, config: (s.config as Cfg | null) ?? {} })),
  };
}
