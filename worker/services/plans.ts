/**
 * Stored generation plans (#1214): the plan, what became of each step, and the one
 * way to start and to end a step. Nothing here prices, sends or makes anything;
 * the orchestrator (#1179) and the quote (#1215) use `claimStep` and `finishStep`.
 */
import type { Env } from "../env";
import { planSchema, type GenerationPlan } from "../../shared/generation-plan";
import { operationId, planView, readsScene, type PlanView, type StepRun } from "../../shared/plan-status";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { ApiError, notFound } from "../lib/errors";
import { now } from "../lib/ids";
import { ownedScene } from "./scene";

interface PlanRow {
  id: string; user_id: string; project_id: string | null; scene_id: string | null; scene_revision: number | null; request_id: string; request_sha256: string;
  origin_kind: "message" | "command" | "studio" | null; origin_id: string | null; plan_json: string; version: number; created_at: string; updated_at: string;
}
interface StepRow { step_id: string; attempt: number; operation_id: string | null; fingerprint: string | null; state: StepRun["state"]; outputs_json: string }
export interface PlanOrigin { kind: "message" | "command" | "studio"; id: string }
export interface PlanRecord extends PlanView {
  id: string; version: number; projectId: string | null; sceneId: string | null; sceneRevision: number | null;
  /** Somebody has changed the scene since. No step that uses it starts until the plan is taken on to the new one. */
  sceneChanged: boolean;
  origin: PlanOrigin | null; createdAt: string; updatedAt: string;
  jobs: { id: string; operation: string | null; status: string; progress: number }[];
}
const conflict = (message: string, code: string, more: object = {}) => new ApiError(409, message, { code, ...more });
const MOVED = "This plan has changed. Load it again.";

async function row(env: Env, userId: string, id: string): Promise<PlanRow> {
  const found = await env.DB.prepare("SELECT * FROM generation_plans WHERE id = ? AND user_id = ?").bind(id, userId).first<PlanRow>();
  if (!found) throw notFound("Plan not found");
  // A deleted scene hides its plans, as it hides everything else about it.
  if (found.scene_id) await ownedScene(env.DB, found.scene_id, userId);
  return found;
}
async function runs(env: Env, userId: string, id: string): Promise<StepRun[]> {
  const { results } = await env.DB.prepare("SELECT * FROM generation_plan_steps WHERE plan_id = ? AND user_id = ?").bind(id, userId).all<StepRow>();
  return results.map((r) => ({ step: r.step_id, attempt: r.attempt, operation: r.operation_id, fingerprint: r.fingerprint, state: r.state, outputs: JSON.parse(r.outputs_json) as string[] }));
}
const planOf = (r: PlanRow): GenerationPlan => planSchema.parse(JSON.parse(r.plan_json));
const revisionOf = async (env: Env, userId: string, sceneId: string) => (await ownedScene(env.DB, sceneId, userId)).revision;

async function record(env: Env, userId: string, r: PlanRow): Promise<PlanRecord> {
  const [view, jobs, revision] = await Promise.all([
    runs(env, userId, r.id).then((all) => planView(planOf(r), all)),
    env.DB.prepare("SELECT id, plan_operation_id, status, progress FROM generation_jobs WHERE plan_id = ? AND user_id = ? ORDER BY created_at, id")
      .bind(r.id, userId).all<{ id: string; plan_operation_id: string | null; status: string; progress: number | null }>(),
    r.scene_id ? revisionOf(env, userId, r.scene_id) : null,
  ]);
  return {
    ...view, id: r.id, version: r.version, projectId: r.project_id, sceneId: r.scene_id, sceneRevision: r.scene_revision,
    sceneChanged: revision !== null && revision !== r.scene_revision,
    origin: r.origin_kind && r.origin_id ? { kind: r.origin_kind, id: r.origin_id } : null, createdAt: r.created_at, updatedAt: r.updated_at,
    jobs: jobs.results.map((j) => ({ id: j.id, operation: j.plan_operation_id, status: j.status, progress: j.progress ?? 0 })),
  };
}
export const readPlan = async (env: Env, userId: string, id: string) => record(env, userId, await row(env, userId, id));

/** Stores a plan once for each request id. The same id with something else in it is refused. */
export async function savePlan(env: Env, userId: string, input: { requestId: string; request: unknown; plan: GenerationPlan; projectId: string | null; origin: PlanOrigin | null }): Promise<{ record: PlanRecord; created: boolean }> {
  const plan = planSchema.parse(input.plan), asked = await sha256Hex(canonicalJson(input.request));
  const id = `plan-${crypto.randomUUID()}`, time = now();
  const written = await env.DB.batch([
    env.DB.prepare(`INSERT INTO generation_plans (id, user_id, project_id, scene_id, scene_revision, request_id, request_sha256, origin_kind, origin_id, plan_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, request_id) DO NOTHING`)
      .bind(id, userId, input.projectId, plan.scene?.id ?? null, plan.scene?.revision ?? null, input.requestId, asked, input.origin?.kind ?? null, input.origin?.id ?? null, JSON.stringify(plan), time, time),
    ...plan.steps.map((s) => env.DB.prepare("INSERT INTO generation_plan_steps (plan_id, step_id, user_id, updated_at) SELECT id, ?, user_id, ? FROM generation_plans WHERE id = ? AND user_id = ?").bind(s.id, time, id, userId)),
  ]);
  const stored = await env.DB.prepare("SELECT * FROM generation_plans WHERE user_id = ? AND request_id = ?").bind(userId, input.requestId).first<PlanRow>();
  if (!stored) throw notFound("Plan not found");
  if (stored.request_sha256 !== asked) throw conflict("This request id was used for something else.", "request-id-used");
  return { record: await readPlan(env, userId, stored.id), created: written[0].meta.changes === 1 };
}
/** What was stored for this request id, before anything is worked out again. */
export async function planForRequest(env: Env, userId: string, requestId: string, request: unknown): Promise<PlanRecord | null> {
  const stored = await env.DB.prepare("SELECT * FROM generation_plans WHERE user_id = ? AND request_id = ?").bind(userId, requestId).first<PlanRow>();
  if (!stored) return null;
  if (stored.request_sha256 !== (await sha256Hex(canonicalJson(request)))) throw conflict("This request id was used for something else.", "request-id-used");
  return readPlan(env, userId, stored.id);
}
export async function listPlans(env: Env, userId: string, sceneId: string): Promise<PlanRecord[]> {
  await ownedScene(env.DB, sceneId, userId);
  const { results } = await env.DB.prepare("SELECT * FROM generation_plans WHERE user_id = ? AND scene_id = ? ORDER BY created_at DESC, id LIMIT 20").bind(userId, sceneId).all<PlanRow>();
  return Promise.all(results.map((r) => record(env, userId, r)));
}

/** Writes only if nobody has written since `r` was read. Both statements happen or neither does. */
async function write(env: Env, r: PlanRow, change: { plan?: GenerationPlan; sceneId?: string | null; sceneRevision?: number | null }, step?: StepRun): Promise<boolean> {
  const time = now(), next = r.version + 1;
  const statements = [
    env.DB.prepare("UPDATE generation_plans SET plan_json = ?, scene_id = ?, scene_revision = ?, version = ?, updated_at = ? WHERE id = ? AND user_id = ? AND version = ?")
      .bind(change.plan ? JSON.stringify(change.plan) : r.plan_json, change.sceneId === undefined ? r.scene_id : change.sceneId, change.sceneRevision === undefined ? r.scene_revision : change.sceneRevision, next, time, r.id, r.user_id, r.version),
  ];
  // changes() is that of the statement before, in the same transaction.
  if (step) statements.push(env.DB.prepare("UPDATE generation_plan_steps SET attempt = ?, operation_id = ?, fingerprint = ?, state = ?, outputs_json = ?, updated_at = ? WHERE plan_id = ? AND step_id = ? AND user_id = ? AND changes() = 1")
    .bind(step.attempt, step.operation, step.fingerprint, step.state, JSON.stringify(step.outputs), time, r.id, step.step, r.user_id));
  return (await env.DB.batch(statements))[0].meta.changes === 1;
}
/** Reads, decides and writes, and does it again if somebody else was faster. */
async function change<T>(env: Env, userId: string, id: string, decide: (r: PlanRow, view: PlanView, all: StepRun[]) => Promise<{ answer: T; write?: () => Promise<boolean> }>): Promise<T> {
  for (let turn = 0; turn < 5; turn++) {
    const r = await row(env, userId, id), all = await runs(env, userId, id);
    const made = await decide(r, await planView(planOf(r), all), all);
    if (!made.write || (await made.write())) return made.answer;
  }
  throw conflict(MOVED, "plan-moved");
}

/** Gives values that were missing, or other ones. Steps made from them start again; the others keep their results. */
export function supplyValues(env: Env, userId: string, id: string, version: number, step: string, values: Record<string, string | number>): Promise<PlanRecord> {
  return change(env, userId, id, async (r, view) => {
    if (r.version !== version) throw conflict(MOVED, "plan-moved", { version: r.version });
    const target = view.plan.steps.find((s) => s.id === step);
    if (!target) throw notFound("Step not found");
    for (const [name, value] of Object.entries(values)) {
      const slot = target.slots.find((s) => s.name === name);
      if (!slot) throw new ApiError(400, `This step has no value called ${name}`, { code: "unknown-value" });
      if (name === "scene") throw new ApiError(400, "The scene of a plan can't be set here", { code: "unknown-value" });
      const number = target.family !== "model3d" && target.family !== "environment";
      if ((typeof value === "number") !== number || (typeof value === "number" && !(value > 0)) || (typeof value === "string" && !value.trim()))
        throw new ApiError(400, `${name} has to be ${number ? "a number above zero, in metres or seconds" : "a few words"}`, { code: "wrong-value" });
    }
    const plan = planSchema.parse({ ...planOf(r), steps: planOf(r).steps.map((s) => s.id !== step ? s : { ...s, slots: s.slots.map((x) => x.name in values ? { name: x.name, value: values[x.name], source: "supplied" } : x) }) });
    return { answer: null, write: () => write(env, r, { plan }) };
  }).then(() => readPlan(env, userId, id));
}
/** Takes the plan on to the scene as it is now. Whatever was made from the earlier one is out of date. */
export function followScene(env: Env, userId: string, id: string, version: number, revision: number): Promise<PlanRecord> {
  return change(env, userId, id, async (r) => {
    if (r.version !== version) throw conflict(MOVED, "plan-moved", { version: r.version });
    if (!r.scene_id) throw new ApiError(400, "This plan has no scene yet", { code: "no-scene" });
    const at = await revisionOf(env, userId, r.scene_id);
    if (at !== revision) throw conflict("The scene has changed again. Load it first.", "scene-changed", { revision: at });
    if (r.scene_revision === at) return { answer: null };
    const plan = planOf(r);
    return { answer: null, write: () => write(env, r, { plan: { ...plan, scene: { id: r.scene_id!, revision: at } }, sceneRevision: at }) };
  }).then(() => readPlan(env, userId, id));
}

export type Claim =
  | { started: true; operation: string; attempt: number; step: PlanView["plan"]["steps"][number]; style: GenerationPlan["style"] }
  | { started: false; because: "needs-values" | "waiting" | "running" | "done" | "failed" | "cancelled" | "scene-changed"; operation: string | null };
/**
 * Starts a step for exactly one caller. Whoever comes second gets the same operation and `started: false`.
 * A step that failed or was cancelled starts again only with `again`, as a new attempt.
 */
export function claimStep(env: Env, userId: string, id: string, step: string, again = false): Promise<Claim> {
  return change<Claim>(env, userId, id, async (r, view) => {
    const v = view.steps.find((s) => s.step === step);
    if (!v) throw notFound("Step not found");
    const free = v.status === "ready" || (again && (v.status === "failed" || v.status === "cancelled"));
    if (!free) return { answer: { started: false, because: v.status as Exclude<typeof v.status, "ready">, operation: v.operation } };
    const planned = view.plan.steps.find((s) => s.id === step)!;
    const usesScene = readsScene(planned.family) || planned.family === "scene";
    if (usesScene && r.scene_id && (await revisionOf(env, userId, r.scene_id)) !== r.scene_revision) return { answer: { started: false, because: "scene-changed", operation: null } };
    const attempt = v.attempt + 1, operation = await operationId(id, v.fingerprint!, attempt);
    return {
      answer: { started: true, operation, attempt, step: planned, style: view.plan.style },
      write: () => write(env, r, {}, { step, attempt, operation, fingerprint: v.fingerprint, state: "running", outputs: [] }),
    };
  });
}

export interface Finished { taken: boolean; because: null | "repeated" | "outdated" | "already-ended" }
export type Ending = { state: "done"; outputs: string[]; scene?: { id: string; revision: number } } | { state: "failed" | "cancelled" };
/**
 * Records how an operation ended. The same ending again changes nothing. One that belongs to an earlier attempt, or to
 * values, files or a scene that have changed since, is not taken: its result must not reach a later step.
 */
export async function finishStep(env: Env, userId: string, id: string, operation: string, ending: Ending): Promise<Finished> {
  if (ending.state === "done" && (!ending.outputs.length || ending.outputs.length > 20 || ending.outputs.some((o) => !/^[0-9a-f]{64}$/.test(o))))
    throw new ApiError(400, "A finished step names 1 to 20 files by their digest", { code: "wrong-outputs" });
  return change<Finished>(env, userId, id, async (r, view, all) => {
    const run = all.find((x) => x.operation === operation), v = run && view.steps.find((s) => s.step === run.step);
    if (!run || !v || v.operation !== operation) return { answer: { taken: false, because: "outdated" } };
    const outputs = ending.state === "done" ? [...ending.outputs].sort() : [];
    if (run.state === ending.state && JSON.stringify(run.outputs) === JSON.stringify(outputs)) return { answer: { taken: false, because: "repeated" } };
    if (run.state !== "running") return { answer: { taken: false, because: "already-ended" } };
    const family = view.plan.steps.find((s) => s.id === run.step)!.family;
    let scene = {};
    if (ending.state === "done" && ending.scene) {
      if (family !== "scene" && family !== "lighting") throw new ApiError(400, "Only a scene step changes the scene", { code: "wrong-scene" });
      if (r.scene_id && r.scene_id !== ending.scene.id) throw new ApiError(400, "That is another scene", { code: "wrong-scene" });
      if ((await revisionOf(env, userId, ending.scene.id)) < ending.scene.revision) throw new ApiError(400, "The scene has no such revision", { code: "wrong-scene" });
      scene = { sceneId: ending.scene.id, sceneRevision: ending.scene.revision };
    }
    return { answer: { taken: true, because: null }, write: () => write(env, r, scene, { ...run, state: ending.state, outputs }) };
  });
}
