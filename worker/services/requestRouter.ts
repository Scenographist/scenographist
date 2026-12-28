/**
 * One entry for a written request (#1213). It answers with exactly one of: a
 * typed answer, questions, an edit proposal, a layout plan, a generation plan,
 * or that none of it can be made here. It asks no model, starts nothing, prices
 * nothing and stores nothing.
 */
import type { Env } from "../env";
import type { Scene } from "../../shared/scene";
import { quotable, unresolved, type Family, type GenerationPlan } from "../../shared/generation-plan";
import { OUTPUTS, routeRequest, type AskedQuestion, type Output } from "./requestRouting";
import { capabilityInventory, publicInventory, type Capability } from "./capabilities";
import { bare, readRequest, type ListedObject, type RequestQuestion, type RequestReading } from "./requestGrammar";

export const REQUEST_CONTRACT = "scenographist.request/v1";

/** The capability each kind of step needs. Null: the Worker does it itself, without a model or a machine. */
const NEEDS: Record<Family, string | null> = {
  layout: null, scene: null, lighting: null, delivery: null,
  model3d: "generation.prompt.meshy", environment: "generation.world.worldlabs", still: "render.still", video: "render.sequence",
  // Nothing makes sound yet, so there is no capability to name.
  audio: "generation.audio",
};
export interface StepReadiness {
  step: string;
  available: boolean;
  capability: string | null;
  reason: string;
  message: string | null;
  /** Codes of the values still missing. A step with any, or made from one with any, is not priced. */
  missing: string[];
  quotable: boolean;
}
type Answer =
  | { code: "object-count"; count: number }
  | { code: "scene-size"; width: number; depth: number; height: number }
  | { code: "object-size"; objectId: string; width: number; depth: number; height: number }
  | { code: "can-make"; outputs: { output: Output; available: boolean; reason: string }[] };
export type RequestResult = { contract: typeof REQUEST_CONTRACT } & (
  | { kind: "answer"; answer: Answer }
  | { kind: "clarification"; questions: (AskedQuestion | { code: RequestQuestion | "which-object"; choices: string[] })[]; outputs: Output[]; excluded: Output[]; plan: GenerationPlan | null; steps: StepReadiness[] }
  /** Nothing is changed: the command rail applies it after the person agrees. */
  | { kind: "edit"; sceneId: string; baseRevision: number; call: Extract<RequestReading, { kind: "edit" }>["call"] }
  | { kind: "layout-plan" | "generation-plan"; outputs: Output[]; excluded: Output[]; plan: GenerationPlan; steps: StepReadiness[] }
  | { kind: "unavailable"; outputs: Output[]; steps: StepReadiness[] }
);

export interface RequestInput { text: string; selection?: string[]; references?: number; seed?: number }

function readiness(family: Family, capabilities: Map<string, Capability>): Pick<StepReadiness, "available" | "capability" | "reason" | "message"> {
  const id = NEEDS[family];
  if (!id) return { available: true, capability: null, reason: "ok", message: null };
  const c = capabilities.get(id);
  if (!c) return { available: false, capability: id, reason: "not_offered", message: "Making sound is not offered yet." };
  return { available: c.state === "available", capability: id, reason: c.reason, message: c.message };
}

const inventory = async (env: Env) => new Map(publicInventory(await capabilityInventory(env)).capabilities.map((c) => [c.id, c]));
/** Whether each of these can be made here now, and the reason when it cannot. */
export async function outputReadiness(env: Env, outputs: readonly Output[]) {
  const capabilities = await inventory(env);
  return outputs.map((output) => ({ output, ...readiness(output, capabilities) }));
}

/** A few questions the scene itself answers. Anything else about a scene is not one of them. `name` is in lower case. */
export function readFactQuestion(text: string): { ask: "can-make" } | { ask: "count" } | { ask: "size"; name: string } | null {
  const asked = text.trim().replace(/[?\s]+$/, "").replace(/\s+/g, " ").toLowerCase();
  if (/^what can (?:you|i|we) (?:make|create|generate|do)(?: here)?$/.test(asked)) return { ask: "can-make" };
  if (/^how many (?:objects|things) (?:are there|are in (?:the|this|my) scene|does (?:the|this|my) scene have)$/.test(asked)) return { ask: "count" };
  const size = /^(?:how (?:big|large) is|what (?:is|are) the (?:size|dimensions) of) (.+)$/.exec(asked);
  return size && { ask: "size", name: size[1].replace(/^(?:the|this|my) /, "") };
}
/** Named as in an edit request: "The Wall" is found by "the wall". A name of signs only has to be exact. */
export const objectsNamed = (scene: Scene, name: string) => scene.objects.filter((o) => o.name.trim().toLowerCase() === name || (!!bare(name) && bare(o.name) === bare(name)));
function answerOf(text: string, scene: Scene | null, capabilities: Map<string, Capability>): Answer | { code: "unknown-object" } | null {
  const question = readFactQuestion(text);
  if (question?.ask === "can-make")
    return { code: "can-make", outputs: OUTPUTS.map((output) => { const r = readiness(output, capabilities); return { output, available: r.available, reason: r.reason }; }) };
  if (!scene || !question) return null;
  if (question.ask === "count") return { code: "object-count", count: scene.objects.length };
  const { name } = question, named = objectsNamed(scene, name);
  if (named.length === 1) return { code: "object-size", objectId: named[0].id, width: named[0].size.width, depth: named[0].size.depth, height: named[0].size.height };
  // An object may be called "scene", so the scene comes second.
  if (!named.length && name === "scene") return { code: "scene-size", ...scene.bounds };
  return { code: "unknown-object" };
}

export async function routeWrittenRequest(env: Env, input: RequestInput, scene: Scene | null): Promise<RequestResult> {
  const contract = REQUEST_CONTRACT;
  const capabilities = await inventory(env);
  const nothing = { outputs: [], excluded: [], plan: null, steps: [] };

  const answer = answerOf(input.text, scene, capabilities);
  if (answer?.code === "unknown-object") return { contract, kind: "clarification", questions: [{ code: "unknown-object", choices: [] }], ...nothing };
  if (answer) return { contract, kind: "answer", answer };

  const routed = await routeRequest({
    text: input.text, references: input.references, seed: input.seed,
    scene: scene && { id: scene.id, revision: scene.revision, bounds: scene.bounds },
  });
  if (scene) {
    const edit = readRequest(input.text, scene.objects as ListedObject[], input.selection ?? []);
    if (edit.kind === "edit") return { contract, kind: "edit", sceneId: scene.id, baseRevision: scene.revision, call: edit.call };
    // "Make a stage 12 x 8 m" has the form of an edit of an object nobody has. What it asks to make is the better reading.
    if (edit.kind !== "none" && !routed.outputs.length)
      return { contract, kind: "clarification", questions: [edit.kind === "ask" ? { code: edit.about, choices: [] } : { code: "which-object", choices: edit.ids }], ...nothing };
  }

  const { outputs, excluded, questions, plan } = routed;
  const steps: StepReadiness[] = (plan?.steps ?? []).map((s) => {
    const ready = readiness(s.family, capabilities);
    return { step: s.id, ...ready, missing: unresolved(s), quotable: ready.available && quotable(plan!, s.id) };
  });
  const asked = steps.filter((s) => outputs.includes(plan!.steps.find((p) => p.id === s.step)!.family as Output));
  // Nobody should answer questions about something that cannot be made whatever they answer.
  if (plan && asked.length && asked.every((s) => !s.available)) return { contract, kind: "unavailable", outputs, steps: asked };
  if (questions.length || !plan) return { contract, kind: "clarification", questions, outputs, excluded, plan, steps };
  return { contract, kind: outputs.every((o) => o === "layout") ? "layout-plan" : "generation-plan", outputs, excluded, plan, steps };
}
