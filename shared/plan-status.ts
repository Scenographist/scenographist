/**
 * Where a stored plan stands (#1214). Pure rules over the plan and what each step
 * last ran with. A step's fingerprint covers everything that its result depends
 * on, so a change upstream makes exactly the steps after it out of date.
 */
import { canonicalJson, sha256Hex } from "./export/take-publication";
import { planSchema, unresolved, type Family, type GenerationPlan, type PlanStep } from "./generation-plan";

/** What is stored of a step: its last run and how that ended. */
export interface StepRun {
  step: string;
  /** Counts the runs. A repeat after a failure is a new one. */
  attempt: number;
  operation: string | null;
  fingerprint: string | null;
  state: "idle" | "running" | "done" | "failed" | "cancelled";
  outputs: string[];
}
export const STEP_STATUSES = ["needs-values", "waiting", "ready", "running", "done", "failed", "cancelled"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];
export interface StepView {
  step: string;
  status: StepStatus;
  /** Names of the values that nobody has given. */
  missing: string[];
  /** Steps that have to be done first. */
  waitsFor: string[];
  /** There is an earlier run or result, made from something that has changed since. It no longer counts. */
  outdated: boolean;
  attempt: number;
  /** The run that counts, or null. */
  operation: string | null;
  outputs: string[];
  fingerprint: string | null;
}
export interface PlanView { plan: GenerationPlan; steps: StepView[]; done: number; total: number; status: "needs-values" | "active" | "done" | "failed" }

/** Steps that look at the scene. A prop, an environment or a sound is made without it, so a change of the scene leaves it alone. */
export const readsScene = (family: Family): boolean => family === "lighting" || family === "still" || family === "video" || family === "delivery";
/** Everything a step's result depends on. */
export function stepFingerprint(plan: GenerationPlan, step: PlanStep): Promise<string> {
  return sha256Hex(canonicalJson({
    contract: plan.contract, style: plan.style, id: step.id, family: step.family, seed: step.seed,
    scene: readsScene(step.family) ? plan.scene : null,
    slots: [...step.slots].sort((a, b) => (a.name < b.name ? -1 : 1)).map(({ name, value }) => ({ name, value })),
    inputs: step.inputs,
  }));
}
/** The same plan, step, inputs and attempt always give the same id, so sending twice is one operation. */
export const operationId = (planId: string, fingerprint: string, attempt: number): Promise<string> =>
  sha256Hex(`${planId}\n${fingerprint}\n${attempt}`);

/** The plan with the files that each step is made from, and where each step stands. */
export async function planView(stored: GenerationPlan, runs: StepRun[]): Promise<PlanView> {
  const byStep = new Map(runs.map((r) => [r.step, r]));
  const views = new Map<string, StepView>(), steps: PlanStep[] = [];
  for (const s of stored.steps) {
    const run = byStep.get(s.id), missing = unresolved(s);
    const waitsFor = s.dependsOn.filter((on) => views.get(on)!.status !== "done");
    const inputs = waitsFor.length ? [] : s.dependsOn.flatMap((on) => views.get(on)!.outputs.map((sha256) => ({ step: on, sha256 })));
    const step = { ...s, inputs };
    steps.push(step);
    const fingerprint = missing.length || waitsFor.length ? null : await stepFingerprint(stored, step);
    const counts = !!run?.operation && run.fingerprint === fingerprint;
    const status: StepStatus = missing.length ? "needs-values" : waitsFor.length ? "waiting"
      : !counts || run!.state === "idle" ? "ready" : run!.state;
    views.set(s.id, {
      step: s.id, status, missing, waitsFor, fingerprint, outdated: !!run?.operation && !counts, attempt: run?.attempt ?? 0,
      operation: counts ? run!.operation : null, outputs: status === "done" ? run!.outputs : [],
    });
  }
  const list = Array.from(views.values()), done = list.filter((v) => v.status === "done").length;
  return {
    plan: planSchema.parse({ ...stored, steps }), steps: list, done, total: list.length,
    status: done === list.length ? "done" : list.some((v) => v.status === "failed") ? "failed" : list.some((v) => v.status === "needs-values") ? "needs-values" : "active",
  };
}
