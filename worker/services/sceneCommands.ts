/**
 * Command rail (#11). A written request becomes tool calls from
 * shared/scene-tools.ts, by fixed rules first (ruleProposal.ts) and by a model
 * only where one may run; planCommands checks and prices them without saving.
 * Apply re-plans on the server against the scene as it is now, ignoring any
 * cost, before value or provenance the client sent, and sends the operations
 * to the scene's Durable Object as one batch with source "rail". Undo reads
 * the #3 log; no operation or inverse is stored here.
 */
import { assertGeneration } from "./switches";
import { inputBytes, inputTooLarge, MODEL_INPUT_BYTES, sceneInput, type SceneInput } from "./model-input";
import { requireEntitlement, requireJobs } from "./entitlements";
import { z } from "zod";
import { historyPage } from "../db/history";
import type { Env } from "../env";
import { ApiError, badRequest, notFound, serviceUnavailable } from "../lib/errors";
import { id, now, objectId as newObjectId } from "../lib/ids";
import { assistanceModelDecision } from "./assistanceModels";
import { readByRules } from "./ruleProposal";
import { gatewayOptions } from "./generation";
import { readScene, createTake } from "./takes";
import { carryMounted } from "../../shared/lens/stage/mounting";
import { writeScene, sceneRequest } from "./scene";
import { candidatePrice, dressableObject, newCandidate, providerFor } from "./dress";
import { objectJobs, quoteJob, startRun } from "./jobs";
import { requireBalance, requireShownPrices, type ShownPrice } from "./job-credits";
import { priceFor, studioJobs } from "./pricing";
import {
  applyOps,
  blockoutSettings,
  SceneValidationError,
  validateScene,
  type Scene,
  type SceneLog,
  type SceneObject,
  type SceneObjectInput,
  type SceneOp,
  type SceneViolation,
} from "../../shared/scene";
import {
  callRefs,
  callTarget,
  findTool,
  generateObjectTool,
  parseToolCall,
  sceneTools,
  type ConnectorCall,
} from "../../shared/scene-tools";
import { resized } from "../../shared/resize";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { RECONCILIATION_REQUIRED, UNDRESSED_KINDS, type Quality } from "../../shared/dress";
import { pinPlacement, type PlaceInput } from "../../shared/equipment/place";

/* ------------------------------------------------------------------ rows */

export interface Change {
  field: string;
  before: number | string | null;
  after: number | string | null;
  unit: "m" | "°" | null;
}
interface RowBase {
  /** Index of the call in the request; the client sends selected calls back. */
  index: number;
  call: ConnectorCall;
  tool: string;
  objectId: string;
  objectName: string;
}
export interface OperationRow extends RowBase {
  kind: "operation";
  op: SceneOp | null;
  /** Every operation of this row, when it takes more than `op`. They are saved and undone together. */
  ops?: SceneOp[];
  changes: Change[];
  credits: number;
  free: boolean;
  /** Who a paid row is bought from. */
  provider?: string;
  /** The candidate starts from a picture, which has its own price. */
  reference?: boolean;
  summary: string;
}
export interface BlockedRow extends RowBase {
  kind: "blocked";
  reason: string;
  violation: SceneViolation | null;
}
export interface ChoiceRow {
  kind: "choice";
  phrase: string;
  candidates: { id: string; name: string }[];
}
export type PlanRow = OperationRow | BlockedRow | ChoiceRow;
export interface Ambiguity {
  phrase: string;
  candidates: string[];
}
export interface PlanContext {
  /** Credits for a regenerate call on an object at a quality. */
  regenerateCredits: (objectId: string, quality: Quality) => number;
  regenerateProvider?: (objectId: string, quality: Quality) => string | undefined;
  regenerateReference?: (objectId: string, quality: Quality) => boolean | undefined;
  /** The model of an object that is added in the same call (#1288). Set for connector calls only. */
  generatePrice?: (quality: Quality) => { credits: number; provider: string };
  newId?: () => string;
}

const length = (v: number) => `${v.toFixed(1)} m`;
const formatValue = (c: Change, v: Change["before"]) =>
  v === null ? "none" : typeof v === "number" ? (c.unit === "°" ? `${v.toFixed(0)}°` : length(v)) : v;
export function describeChange(c: Change) {
  if (c.before === null && c.field === "added") return `added ${c.after}`;
  if (c.field === "removed") return "removed";
  return `${c.field} ${formatValue(c, c.before)} to ${formatValue(c, c.after)}`;
}
export function rowSummary(row: Pick<OperationRow, "tool" | "objectName" | "changes" | "credits">) {
  const changes = row.changes.map(describeChange).filter((s) => s !== "removed");
  return [`${row.tool.replace(/_/g, " ")} ${row.objectName}`, ...changes, row.credits ? `${row.credits} credits` : "free"].join(", ");
}

const exact = (c: Change, v: Change["before"]) => `${Number(Number(v).toFixed(2))}${c.unit === "°" ? "°" : ` ${c.unit}`}`;
/**
 * Names a change by the objects and sizes it is about. A take can be shared, so
 * the words that asked for it stay out, and a material, which is typed, is only
 * said to be new.
 */
export const changeName = (rows: Pick<OperationRow, "objectName" | "changes">[]) =>
  rows.map((row) => [row.objectName, ...row.changes.map((c) =>
    c.unit ? `${c.field} ${exact(c, c.before)} to ${exact(c, c.after)}` : c.field === "material" ? "new material" : c.field)].join(", "))
    .join("; ").slice(0, 200) || "Change";

/** What a row saves. Empty for a row that starts a job instead. */
export const rowOps = (row: Pick<OperationRow, "op" | "ops">): SceneOp[] => row.ops ?? (row.op ? [row.op] : []);

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
function changesOf(op: SceneOp, before: SceneObject | undefined, after: SceneObject | undefined): Change[] {
  switch (op.type) {
    case "move": {
      const labels = { x: "x", y: "height", z: "z" } as const;
      return (["x", "y", "z"] as const)
        .filter((k) => !near(before!.position[k], after!.position[k]))
        .map((k) => ({ field: labels[k], before: before!.position[k], after: after!.position[k], unit: "m" as const }));
    }
    case "resize":
      return (["width", "depth", "height"] as const)
        .filter((k) => !near(before!.size[k], after!.size[k]))
        .map((k) => ({ field: k, before: before!.size[k], after: after!.size[k], unit: "m" as const }));
    case "rotate":
      return (["x", "y", "z"] as const)
        .filter((k) => !near(before!.rotation[k], after!.rotation[k]))
        .map((k) => ({ field: `rotation ${k}`, before: before!.rotation[k], after: after!.rotation[k], unit: "°" as const }));
    case "set material":
      return [{ field: "material", before: before!.material, after: after!.material, unit: null }];
    case "add": {
      const s = after!.size;
      return [
        {
          field: "added",
          before: null,
          after: `${after!.kind.replace(/_/g, " ")} ${s.width.toFixed(1)} × ${s.depth.toFixed(1)} × ${s.height.toFixed(1)} m`,
          unit: null,
        },
      ];
    }
    case "remove":
      return [{ field: "removed", before: before!.name, after: null, unit: null }];
    default:
      return [];
  }
}

const PLACE = "place_equipment";
/** The planned operations in the order they were checked: placed equipment after everything it may depend on. */
const orderedOps = (rows: PlanRow[]) => {
  const ops = rows.filter((r): r is OperationRow => r.kind === "operation");
  return [...ops.filter((r) => r.tool !== PLACE), ...ops.filter((r) => r.tool === PLACE)].flatMap(rowOps);
};
const violationKey = (v: SceneViolation) => `${v.code}:${v.message}`;

/**
 * Check and price tool calls against a scene without saving. Calls that fail
 * their tool schema are discarded; calls naming a missing object, or whose
 * result the shared validator refuses, become blocked rows carrying the typed
 * violation. Each call is checked on its own against the scene, so unchecking
 * one row never changes another. Placed equipment is the exception: a piece may
 * belong to one the request changes or places before it, such as a light on a bar
 * it also moves, so it is checked last, on the scene those leave. Where it goes is then written into the call, so
 * unchecking a row moves nothing, and a light whose bar was unchecked is refused.
 */
export function planCommands(
  scene: Scene,
  rawCalls: unknown[],
  ambiguity: Ambiguity | null,
  context: PlanContext,
): { rows: PlanRow[]; discarded: number } {
  const rows: PlanRow[] = [];
  let discarded = 0;
  let existing = new Set(validateScene(scene).map(violationKey));
  const byId = new Map(scene.objects.map((o) => [o.id, o]));
  const ambiguous = new Set<string>();
  if (ambiguity) {
    const candidates = ambiguity.candidates
      .map((id) => byId.get(id))
      .filter((o): o is SceneObject => !!o)
      .map((o) => ({ id: o.id, name: o.name }));
    if (candidates.length) {
      rows.push({ kind: "choice", phrase: ambiguity.phrase, candidates });
      // Nothing acts on an ambiguous object until one is chosen.
      if (candidates.length > 1) for (const c of candidates) ambiguous.add(c.id);
    }
  }
  const newId = context.newId ?? newObjectId;
  let placed = scene;

  const calls = rawCalls.map((raw) => parseToolCall(raw, !!context.generatePrice));
  const plan = (parsed: ReturnType<typeof parseToolCall>, index: number) => {
    if (!parsed) {
      discarded++;
      return;
    }
    const { tool, input } = parsed;
    const call = { tool: tool.name, input } as ConnectorCall;
    const target = callTarget(input);
    const place = tool.name === PLACE ? (input as PlaceInput) : null, base = place ? placed : scene;
    if (callRefs(input).some((ref) => ambiguous.has(ref))) {
      discarded++;
      return;
    }
    const object = target ? byId.get(target) : undefined;
    const blocked = (objectId: string, objectName: string, violation: SceneViolation | null, reason?: string) =>
      rows.push({
        kind: "blocked",
        index,
        call,
        tool: tool.name,
        objectId,
        objectName,
        violation,
        reason: reason ?? violation?.message ?? "Refused",
      });

    if (tool.operation === null) {
      // regenerate: not a scene operation; it starts one job.
      if (!object)
        return blocked(target ?? "", target ?? "unknown object", {
          code: "invalid-operation",
          message: `Object not found: ${target}`,
          objectIds: target ? [target] : [],
        });
      if (UNDRESSED_KINDS.has(object.kind))
        return blocked(object.id, object.name, null, `${object.name} is a ${object.kind} and is not generated`);
      const quality = (input.quality as Quality) ?? "draft";
      let credits: number;
      try {
        credits = context.regenerateCredits(object.id, quality);
      } catch (e) {
        return blocked(object.id, object.name, null, e instanceof Error ? e.message : "No price");
      }
      const changes: Change[] = [
        { field: "model", before: object.status, after: `new ${quality} candidate`, unit: null },
      ];
      const row = { tool: tool.name, objectName: object.name, changes, credits };
      rows.push({
        kind: "operation",
        index,
        call,
        tool: tool.name,
        objectId: object.id,
        objectName: object.name,
        op: null,
        changes,
        credits,
        free: false,
        provider: context.regenerateProvider?.(object.id, quality),
        ...(context.regenerateReference?.(object.id, quality) ? { reference: true } : {}),
        summary: rowSummary(row),
      });
      return;
    }

    let op: SceneOp;
    try {
      op = tool.toOp!(input, newId, base);
    } catch (e) {
      if (!(e instanceof SceneValidationError)) throw e;
      return blocked(target ?? "", (input.name as string) ?? (input.type as string), e.violations[0]);
    }
    if (place && op.type === "add") call.input = { ...pinPlacement(place, op.object) };
    else if (op.type === "add") call.input = { ...input, id: op.object.id };
    const opId = op.type === "add" ? op.object.id : target!;
    if (op.type !== "add" && !object)
      return blocked(opId, opId, {
        code: "invalid-operation",
        message: `Object not found: ${opId}`,
        objectIds: [opId],
      });
    // An object the scene has and the request removes: one id for both would leave undo nothing to put back.
    if (place && byId.has(opId))
      return blocked(opId, byId.get(opId)!.name, { code: "duplicate-id", message: "Object id already exists", objectIds: [opId] });
    let ops = [op];
    if (op.type === "resize" && input.keepBase) {
      const { position } = resized(object!, op.size);
      if (position.y !== object!.position.y) ops = [op, { type: "move", id: opId, position }];
    }
    let next: Scene;
    let along = 0;
    try {
      const full = carryMounted(base, ops);
      along = new Set(full.slice(1).flatMap((o) => ("id" in o && o.id !== opId ? [o.id] : []))).size;
      next = applyOps(base, full);
    } catch (e) {
      if (e instanceof SceneValidationError) return blocked(opId, object?.name ?? opId, e.violations[0]);
      return blocked(opId, object?.name ?? opId, {
        code: "invalid-operation",
        message: e instanceof Error ? e.message : "Invalid operation",
        objectIds: [opId],
      });
    }
    const added = validateScene(next).filter((v) => !existing.has(violationKey(v)));
    if (added.length) {
      const own = added.find((v) => v.objectIds?.includes(opId)) ?? added[0];
      return blocked(opId, object?.name ?? (op.type === "add" ? op.object.name : opId), own);
    }
    if (place) placed = next;
    const after = next.objects.find((o) => o.id === opId);
    const changes = changesOf(op, object, after);
    // generate_object: the grey shape, then one job for its model.
    let credits = 0, provider: string | undefined;
    if (tool.spendsCredits) {
      const quality = input.quality as Quality;
      try {
        ({ credits, provider } = context.generatePrice!(quality));
      } catch (e) {
        return blocked(opId, after!.name, null, e instanceof Error ? e.message : "No price");
      }
      changes.push({ field: "model", before: "blockout", after: `new ${quality} candidate`, unit: null });
    }
    const objectName = object?.name ?? after!.name;
    rows.push({
      kind: "operation",
      index,
      call,
      tool: tool.name,
      objectId: opId,
      objectName,
      op,
      ...(ops.length > 1 ? { ops } : {}),
      changes,
      credits,
      free: !tool.spendsCredits,
      ...(provider ? { provider } : {}),
      summary: rowSummary({ tool: tool.name, objectName: along ? `${objectName} with ${along} fixture${along === 1 ? "" : "s"}` : objectName, changes, credits }),
    });
  };
  const places = (parsed: ReturnType<typeof parseToolCall>) => parsed?.tool.name === PLACE;
  calls.forEach((c, i) => { if (!places(c)) plan(c, i); });
  if (calls.some(places)) {
    try {
      placed = applyOps(scene, carryMounted(scene, orderedOps(rows)));
    } catch {
      // These changes cannot be made together, so applying them is refused whole.
    }
    existing = new Set(validateScene(placed).map(violationKey));
    calls.forEach((c, i) => { if (places(c)) plan(c, i); });
    const at = (r: PlanRow) => (r.kind === "choice" ? -1 : r.index);
    rows.sort((a, b) => at(a) - at(b));
  }
  return { rows, discarded };
}

/* ----------------------------------------------------------------- model */

export const COMMAND_MODEL = "@cf/meta/llama-3.1-8b-instruct";
export interface CommandModelRequest {
  instruction: string;
  mentions: string[];
  scene: {
    discipline: string;
    bounds: Scene["bounds"];
    structureLocked: boolean;
  } & SceneInput;
  tools: { name: string; description: string; input_schema: Record<string, unknown> }[];
}
/** Who asks, about which revision. `signal` aborts when the person has gone. */
export interface CommandRun {
  userId: string;
  sceneId: string;
  projectId: string;
  baseRevision: number;
  signal?: AbortSignal;
}
export type CommandModel = (env: Env, request: CommandModelRequest, run?: CommandRun) => Promise<unknown>;

export const modelOutputSchema = z.object({
  calls: z.array(z.unknown()).max(50),
  /** Objects from "others" the model needs in full before it can answer. */
  read: z.array(z.string().max(100)).max(20).optional(),
  ambiguity: z
    .object({ phrase: z.string().min(1).max(200), candidates: z.array(z.string().max(100)).max(20) })
    .nullable()
    .optional(),
});

/** The tool list sent to the model; the same registry apply validates against. */
export function modelTools() {
  return sceneTools.map((t) => ({ name: t.name, description: t.description, input_schema: t.jsonSchema }));
}
export const COMMAND_JSON_SCHEMA = {
  type: "object",
  properties: {
    calls: {
      type: "array",
      items: {
        anyOf: sceneTools.map((t) => ({
          type: "object",
          properties: { tool: { type: "string", enum: [t.name] }, input: t.jsonSchema },
          required: ["tool", "input"],
          additionalProperties: false,
        })),
      },
    },
    read: { type: "array", maxItems: 20, items: { type: "string" } },
    ambiguity: {
      type: ["object", "null"],
      properties: {
        phrase: { type: "string" },
        candidates: { type: "array", items: { type: "string" } },
      },
      required: ["phrase", "candidates"],
      additionalProperties: false,
    },
  },
  required: ["calls"],
  additionalProperties: false,
};
export const COMMAND_SYSTEM = `You edit a 3D scene for a set designer by calling tools.
Reply with JSON only: {"calls":[{"tool":name,"input":{...}}],"ambiguity":null}.
Use only the listed tools and object ids from the scene listing. Lengths are metres,
rotations degrees. position is the box centre; "height" of an object usually means
its position.y. Give absolute values: to lower an object by 1.5 m, subtract 1.5 from
its position.y. Objects in "mentions" are the ones the designer picked with @.
Use "place_equipment" for sound, projection, lighting, screens, rigging, audience and
cameras, one call each and what others hang on first; use "add" for plain shapes.
If a phrase could mean more than one object, return no call for it and set
"ambiguity" to {"phrase":the words,"candidates":[the matching ids]}.
In a large scene "others" lists more objects by role, as [role, [[id, name], ...]]. Never guess their
position or size: reply {"calls":[],"read":[their ids]} and you get them in full.`;

/** The model call has no price and nothing charges for it, so only the free rules read commands wherever work is charged (#1079). */
const hostedModelAllowed = (env: Env) => !studioJobs.charge && !!env.AI && assistanceModelDecision(COMMAND_MODEL, "structured-text").ok;

export const defaultCommandModel: CommandModel = async (env, request) => {
  if (!hostedModelAllowed(env))
    throw serviceUnavailable("Command inference is unavailable. Use the Studio inspector to edit directly.");

  const result = await env.AI.run(
    COMMAND_MODEL,
    {
      messages: [
        { role: "system", content: COMMAND_SYSTEM },
        { role: "user", content: JSON.stringify(request) },
      ],
      max_tokens: 2048,
      response_format: { type: "json_schema", json_schema: COMMAND_JSON_SCHEMA },
    },
    gatewayOptions({ env }),
  );
  const response = (result as { response?: unknown }).response;
  return typeof response === "string" ? JSON.parse(response) : response;
};

/* -------------------------------------------------------------- services */

/** Prices for every regenerate call, looked up before the pure planner runs. */
export async function planContext(
  env: Env,
  userId: string,
  scene: Scene,
  calls: unknown[],
  source: CommandSource = "rail",
): Promise<PlanContext> {
  const prices = new Map<string, Awaited<ReturnType<typeof candidatePrice>>>();
  const held = new Map<string, string>();
  for (const raw of calls) {
    const parsed = parseToolCall(raw);
    if (parsed?.tool.name !== "regenerate") continue;
    const target = callTarget(parsed.input);
    const quality = (parsed.input.quality as Quality) ?? "draft";
    if (!target || !scene.objects.some((o) => o.id === target)) continue;
    // regenerateObject refuses this one, so it must not be approved as one part of a run.
    const [latest] = await objectJobs(env, userId, scene.id, target);
    if (latest?.kind === "object" && latest.reconciliationRequired) {
      held.set(target, `${scene.objects.find((o) => o.id === target)!.name}: ${RECONCILIATION_REQUIRED}`);
      continue;
    }
    try {
      prices.set(`${target}:${quality}`, await candidatePrice(env, userId, scene.id, target, quality));
    } catch {
      // Left unpriced; the planner blocks the row.
    }
  }
  return {
    regenerateCredits: (objectId, quality) => {
      const price = prices.get(`${objectId}:${quality}`);
      if (!price) throw new Error(held.get(objectId) ?? "No price for this generation");
      return price.credits;
    },
    regenerateProvider: (objectId, quality) => prices.get(`${objectId}:${quality}`)?.provider,
    regenerateReference: (objectId, quality) => prices.get(`${objectId}:${quality}`)?.reference,
    ...(source === "mcp"
      ? { generatePrice: (quality: Quality) => ({ credits: priceFor("object", providerFor(quality), quality).credits, provider: providerFor(quality) }) }
      : {}),
  };
}

export interface CommandRequest {
  instruction: string;
  mentions?: string[];
  selection?: string[];
}
const inScene = (scene: Scene, ids: string[] = []) => ids.filter((id) => scene.objects.some((o) => o.id === id));
/** The fixed rules on one scene, planned with the scene's own checks. */
export const proposeByRules = (scene: Scene, input: CommandRequest) =>
  readByRules(scene, input.instruction, inScene(scene, input.mentions), inScene(scene, input.selection), (calls, ambiguity) =>
    planCommands(scene, calls, ambiguity, { regenerateCredits: () => { throw new Error("Paid generation is not available here"); } }));

export async function proposeCommand(
  env: Env,
  userId: string,
  sceneId: string,
  input: CommandRequest,
  model: CommandModel = defaultCommandModel,
  signal?: AbortSignal,
) {
  const scene = await readScene(env, userId, sceneId);
  const mentions = inScene(scene, input.mentions);
  // Rules first: they call no model and propose only free edits.
  const rules = proposeByRules(scene, input);
  if (rules.reason !== "not-read" || (model === defaultCommandModel && !hostedModelAllowed(env)))
    return { revision: scene.revision, ...rules };
  await requireEntitlement(env, userId, "generation.kinds", "commands");
  const ask = async (full: ReadonlySet<string>) => {
    const request = {
      instruction: input.instruction,
      mentions,
      scene: { discipline: scene.discipline, bounds: scene.bounds, structureLocked: blockoutSettings(scene).structureLocked },
      tools: modelTools(),
    };
    const room = MODEL_INPUT_BYTES - inputBytes(COMMAND_SYSTEM) - inputBytes(COMMAND_JSON_SCHEMA) - inputBytes(request);
    const shown = sceneInput(scene.objects, full, room);
    let raw: unknown;
    try {
      raw = await model(
        env,
        { ...request, scene: { ...request.scene, ...shown } },
        { userId, sceneId, projectId: scene.projectId, baseRevision: scene.revision, signal },
      );
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw serviceUnavailable("The command model is unavailable; try again");
    }
    const output = modelOutputSchema.safeParse(raw);
    // A command never falls back to a guess.
    if (!output.success) throw serviceUnavailable("The command model returned no usable plan; try again");
    // Changes are absolute, so one for an object the model saw only by name would be a guess.
    // So would a place on or beside one.
    const seen = new Set(shown.objects.map((o) => o.id));
    const targets = output.data.calls.flatMap((call) => callRefs(parseToolCall(call)?.input ?? {}));
    const unseen = [...(output.data.read ?? []), ...targets].filter((id) => !seen.has(id) && scene.objects.some((o) => o.id === id));
    return { ...output.data, unseen };
  };
  let output = await ask(new Set(mentions));
  // One more look, with the objects it asked for or tried to change in full.
  if (output.unseen.length) output = await ask(new Set([...mentions, ...output.unseen]));
  if (output.unseen.length) throw inputTooLarge('This scene is too large to search in one request. Pick the objects to change with "@", then ask again.');
  const context = await planContext(env, userId, scene, output.calls);
  const plan = planCommands(scene, output.calls, output.ambiguity ?? null, context);
  return { revision: scene.revision, reader: "model" as const, reason: null, message: null, examples: [], ...plan };
}

export interface CommandRecord {
  id: string;
  sceneId: string;
  /** The work session it was applied from, or null. */
  sessionId: string | null;
  instruction: string;
  batchRevision: number | null;
  undoRevision: number | null;
  creditsCharged: number;
  takeId: string | null;
  createdAt: string;
  undoneAt: string | null;
}
interface CommandRow {
  id: string;
  scene_id: string;
  session_id: string | null;
  instruction: string;
  batch_revision: number | null;
  undo_revision: number | null;
  credits_charged: number;
  take_id: string | null;
  created_at: string;
  undone_at: string | null;
}
const toCommand = (r: CommandRow): CommandRecord => ({
  id: r.id,
  sceneId: r.scene_id,
  sessionId: r.session_id,
  instruction: r.instruction,
  batchRevision: r.batch_revision,
  undoRevision: r.undo_revision,
  creditsCharged: r.credits_charged,
  takeId: r.take_id,
  createdAt: r.created_at,
  // Claimed is not yet undone: the scene may still hold the command's batch.
  undoneAt: r.undo_revision === null ? null : r.undone_at,
});

async function sceneError(response: Response, fallback: string) {
  const body = (await response.json().catch(() => ({}))) as { error?: string; details?: unknown };
  return new ApiError(response.status as 422, body.error ?? fallback, body.details);
}

export type CommandSource = "rail" | "mcp";
/** A retried apply sends the same operation id, and the revision its preview was checked against (#552). */
export interface CommandGuard {
  operationId: string;
  baseRevision: number;
}
export type CommandInput =
  | { instruction: string; calls: ConnectorCall[]; guard?: CommandGuard; sessionId?: undefined; prices?: ShownPrice[] }
  /** A work session applies only free changes; its private request is not copied into a take. */
  | { instruction?: undefined; calls: ConnectorCall[]; guard: CommandGuard; sessionId: string; prices?: undefined };
export interface ApplyOptions {
  source?: CommandSource;
  /** Counts a command that starts paid work against the limit for generation requests. */
  admit?: () => Promise<void>;
  /** Set once anything changed or started, so that a caller never offers all of it again. */
  progress?: { started: boolean };
}

/** The same request always gets the same command id, so the primary key admits it once. */
const commandHash = async (userId: string, sceneId: string, input: object) =>
  `cmd-${(await sha256Hex(canonicalJson({ userId, sceneId, ...input }))).slice(0, 32)}`;
const guardedId = (userId: string, sceneId: string, { prices: _prices, ...input }: CommandInput) =>
  commandHash(userId, sceneId, input);
/** One proposal keeps the same id through rechecks and retries. */
export const sessionCommandId = (userId: string, sceneId: string, sessionId: string, proposalId: string) =>
  commandHash(userId, sceneId, { sessionId, proposalId });

export async function sceneLog(env: Env, userId: string, sceneId: string, since: number) {
  const response = await sceneRequest(env, userId, sceneId, `/log?since=${since}`);
  if (!response.ok) throw await sceneError(response, "Could not read the scene history");
  return (await response.json()) as SceneLog[];
}

export interface NotStartedCall {
  index: number;
  objectId: string;
  objectName: string;
  reason: string;
  /** It may have started after all, so it must not simply be sent again. */
  unknown?: true;
}
export interface AppliedCommand {
  command: CommandRecord;
  summary: string;
  takeId: string | null;
  takeName: string | null;
  jobs: string[];
  /** What was done. */
  rows: Omit<OperationRow, "op">[];
  /** Paid calls that did not start, by their index in the request. */
  notStarted: NotStartedCall[];
  /** The scene's revision now, its take included: what applying the rest starts from. Null when nothing is left. */
  restRevision: number | null;
  /** An earlier delivery of the same request applied it; this one wrote nothing. */
  replayed: boolean;
}

/** The jobs a command started, oldest first. A retry keeps its batch, so it is left out. */
async function commandJobs(env: Env, userId: string, commandId: string) {
  return (await env.DB.prepare(
    "SELECT id, object_id FROM generation_jobs WHERE batch_id = ? AND user_id = ? AND retry_of IS NULL ORDER BY created_at, id",
  ).bind(commandId, userId).all<{ id: string; object_id: string | null }>()).results;
}

const startsJob = (tool: string) => (findTool(tool) ?? generateObjectTool).spendsCredits;

/** Long after any request has ended. Until then a paid call without a job may still be starting. */
const STARTING_MS = 5 * 60_000;

/** What an earlier delivery of this request recorded, or null. Nothing is written or charged. `ended`: it is known to be over. */
export async function appliedCommand(env: Env, userId: string, commandId: string, calls: ConnectorCall[] = [], ended = false): Promise<AppliedCommand | null> {
  const row = await env.DB.prepare(
    `SELECT c.*, t.name AS take_name, t.summary AS take_summary FROM scene_commands c
     LEFT JOIN takes t ON t.id = c.take_id WHERE c.id = ? AND c.user_id = ?`,
  )
    .bind(commandId, userId)
    .first<CommandRow & { take_name: string | null; take_summary: string | null }>();
  if (!row) return null;
  const jobs = await commandJobs(env, userId, commandId);
  const left = [...jobs];
  const missing = calls.flatMap((call, index) => {
    if (!startsJob(call.tool)) return [];
    const objectId = callTarget(call.input) ?? "";
    const at = left.findIndex((j) => j.object_id === objectId);
    if (at < 0) return [{ index, objectId }];
    left.splice(at, 1);
    return [];
  });
  if (!ended && missing.length && !row.take_id && Date.now() - Date.parse(row.created_at) < STARTING_MS)
    throw new ApiError(409, "This is still being started. Apply it again in a moment to see the result. Nothing is started twice.", { reason: "in_progress" });
  const scene = missing.length ? await readScene(env, userId, row.scene_id) : null;
  return {
    command: toCommand(row),
    summary: row.take_summary ?? "",
    takeId: row.take_id,
    takeName: row.take_name,
    jobs: jobs.map((j) => j.id),
    rows: [],
    notStarted: missing.map((m) => ({
      ...m,
      objectName: scene!.objects.find((o) => o.id === m.objectId)?.name ?? m.objectId,
      reason: "It was not started by the earlier request.",
    })),
    restRevision: scene?.revision ?? null,
    replayed: true,
  };
}

/**
 * Apply the selected calls as one batch with source "rail" (or "mcp" when the
 * remote MCP server calls it, #21), start one job per regenerate row, save one
 * take and record the command. It throws only while nothing was started or when
 * the record itself fails; anything else that did not start is in `notStarted`.
 */
export async function applyCommand(
  env: Env,
  userId: string,
  sceneId: string,
  input: CommandInput,
  options: ApplyOptions = {},
): Promise<AppliedCommand> {
  const { source = "rail", admit, progress = { started: false } } = options;
  const { guard, sessionId } = input;
  const commandId = input.sessionId !== undefined ? await sessionCommandId(userId, sceneId, input.sessionId, input.guard.operationId)
    : guard ? await guardedId(userId, sceneId, input) : id("cmd");
  if (guard) {
    const earlier = await appliedCommand(env, userId, commandId, input.calls);
    if (earlier) return earlier;
  }
  let scene = await readScene(env, userId, sceneId);
  // The batch committed but its command row did not: finish that delivery
  // instead of applying the batch again.
  let batchRevision: number | null = null;
  if (guard && scene.revision !== guard.baseRevision) {
    const [next] = await sceneLog(env, userId, sceneId, guard.baseRevision);
    if (next?.revision !== guard.baseRevision + 1 || next.commandId !== commandId)
      throw new ApiError(409, "The scene changed since this preview. Send the request again to check it.", {
        revision: scene.revision,
      });
    batchRevision = next.revision;
  }
  const resumed = batchRevision !== null;
  const context = await planContext(env, userId, scene, input.calls, source);
  const { rows, discarded } = planCommands(scene, input.calls, null, context);
  if (discarded) throw badRequest("A selected call does not match its tool");
  const blocked = rows.filter((r): r is BlockedRow => r.kind === "blocked");
  // A resumed command was checked before its batch committed.
  if (blocked.length && !resumed)
    throw new ApiError(
      422,
      blocked[0].reason,
      blocked.map((b) => b.violation ?? { code: "invalid-operation", message: b.reason, objectIds: [b.objectId] }),
    );
  const operations = rows.filter((r): r is OperationRow => r.kind === "operation");
  const ops = carryMounted(scene, orderedOps(rows));
  const paid = operations.filter((r) => !r.free);
  if (sessionId !== undefined && paid.length)
    throw new ApiError(409, "This change costs credits. A session applies free changes only.");
  const instruction = input.instruction ?? changeName(operations);
  const quality = (r: OperationRow) => (r.call.input.quality as Quality) ?? "draft";
  // Refuse before any write: a provider that is not configured or is paused, another price than
  // the one shown, a plan or balance with too little left for all of it, or too many requests.
  const check = async () => {
    for (const r of paid) {
      if (!r.op) dressableObject(scene, r.objectId);
      quoteJob(env, { kind: "object", provider: r.provider, quality: quality(r), referenceKey: r.reference } as never);
    }
    if (paid.length) await assertGeneration(env, userId, ...paid.map((r) => r.provider!));
    const jobs = paid.map((r) => ({ kind: "object", provider: r.provider!, quality: quality(r), reference: r.reference }));
    await requireJobs(env, userId, jobs);
    requireShownPrices(paid.map((r) => ({ credits: r.credits, provider: r.provider! })), input.prices);
    await requireBalance(env, userId, jobs);
    // An interrupted delivery was already counted before it wrote its batch.
    if (paid.length && !resumed) await admit?.();
  };
  let refusal: unknown;
  await check().catch((error) => {
    // The free edits of a resumed command are in the scene already; only its paid part is refused.
    if (!resumed) throw error;
    refusal = error;
  });

  if (ops.length && !resumed) {
    // From here only a refusal proves that nothing changed; a lost answer does not.
    progress.started = true;
    const response = await writeScene(
      env, userId, sceneId, { baseRevision: scene.revision, ops }, source, "drawn", guard && commandId,
    );
    // Another delivery of this request may have committed since the read above.
    // The revision has moved, so this call answers from what is recorded. A 409
    // at the same revision is a refusal, such as a direct edit of a CAD part.
    if (guard && response.status === 409 && (await readScene(env, userId, sceneId)).revision !== scene.revision)
      return applyCommand(env, userId, sceneId, input, options);
    if (!response.ok) {
      progress.started = false;
      throw await sceneError(response, "The scene refused the command");
    }
    scene = (await response.json()) as Scene;
    batchRevision = scene.revision;
  }
  // Recorded before any job starts: only the delivery that inserts this row
  // may start paid work, so a duplicate or a retry never charges again.
  const recorded = await env.DB.prepare(
    `INSERT INTO scene_commands (id, scene_id, user_id, instruction, batch_revision, credits_charged, take_id, created_at, session_id)
     VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?) ON CONFLICT(id) DO NOTHING`,
  )
    .bind(commandId, sceneId, userId, instruction, batchRevision, now(), sessionId ?? null)
    .run();
  if (!recorded.meta.changes) return (await appliedCommand(env, userId, commandId, input.calls))!;

  const run = await startRun(paid, async (r) => {
    if (refusal) throw refusal;
    const object = scene.objects.find((o) => o.id === r.objectId);
    if (!object) throw new ApiError(409, "The object is no longer in the scene.");
    const job = await newCandidate(env, userId, scene, object, {
      quality: quality(r),
      ...(typeof r.call.input.prompt === "string" ? { prompt: r.call.input.prompt } : {}),
    }, {
      batchId: commandId,
      operation: `command:${commandId}:${r.index}`,
      confirm: { prices: [{ credits: r.credits, provider: r.provider! }] },
    });
    progress.started = true;
    await env.DB.prepare("UPDATE scene_commands SET credits_charged = credits_charged + ? WHERE id = ? AND user_id = ?")
      .bind(job.costCredits ?? 0, commandId, userId)
      .run()
      .catch(() => console.error(`Command ${commandId} does not show the price of ${job.id}`));
    return job;
  });
  if (run.error && run.nothing && batchRevision === null) {
    // Nothing was done, so the same request may be applied again.
    await env.DB.prepare("DELETE FROM scene_commands WHERE id = ? AND user_id = ?").bind(commandId, userId).run();
    throw run.error;
  }
  if (run.error && run.nothing && paid.length === operations.length && paid.every((r) => r.op)) {
    // Only generated objects were asked for and none of them started. Their grey shapes go again:
    // nobody asked for those alone, and the proposal would add a second one when it is tried again.
    await undoCommand(env, userId, commandId);
    progress.started = false;
    throw run.error;
  }
  progress.started = true;
  const named = (r: { index: number; objectId: string; objectName: string }) => ({ index: r.index, objectId: r.objectId, objectName: r.objectName });
  const notStarted: NotStartedCall[] = [
    // Only a resumed command gets here with a paid call that can no longer be planned.
    ...blocked.filter((b) => startsJob(b.tool)).map((b) => ({ ...named(b), reason: b.reason })),
    ...run.notStarted.map(({ item, ...n }) => ({ ...named(item), ...n })),
  ];
  const done = operations.filter((r) => r.op || run.started.some((s) => s.item === r));
  const summary = [...done.map((r) => r.summary), ...notStarted.map((n) => `not started: ${n.objectName}, ${n.reason}`)].join("; ");
  // Everything that was going to start has started: a take that cannot be saved must not hide that.
  const take = await createTake(env, userId, sceneId, {
    name: instruction.slice(0, 200),
    summary: summary.slice(0, 300),
  }).catch((error) => {
    console.error(`No take was saved for command ${commandId}:`, error);
    return null;
  });
  if (take) await env.DB.prepare("UPDATE scene_commands SET take_id = ? WHERE id = ?").bind(take.id, commandId).run();
  return {
    command: await getCommand(env, userId, commandId),
    summary,
    takeId: take?.id ?? null,
    takeName: take?.name ?? null,
    jobs: run.started.map((s) => s.job.id),
    rows: done.map(({ op: _op, ...r }) => r),
    notStarted,
    restRevision: notStarted.length ? await readScene(env, userId, sceneId).then((s) => s.revision, () => scene.revision) : null,
    replayed: false,
  };
}

async function commandRow(env: Env, userId: string, commandId: string) {
  const row = await env.DB.prepare("SELECT * FROM scene_commands WHERE id = ? AND user_id = ?")
    .bind(commandId, userId)
    .first<CommandRow>();
  if (!row) throw notFound("Command not found");
  return row;
}
export async function getCommand(env: Env, userId: string, commandId: string) {
  return toCommand(await commandRow(env, userId, commandId));
}
export async function listCommands(env: Env, userId: string, sceneId: string) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM scene_commands WHERE scene_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 50",
  )
    .bind(sceneId, userId)
    .all<CommandRow>();
  return results.map(toCommand);
}
/** Commands of a scene in pages, newest first (#1387). */
export async function pageCommands(env: Env, userId: string, sceneId: string, page: { limit: number; cursor?: string }) {
  const { rows, next, total } = await historyPage<CommandRow>(env.DB, "scene_commands", sceneId, userId, page);
  return { commands: rows.map(toCommand), next, total };
}

/** Locks only refuse edits; replaying history ignores them. */
function unlocked(scene: Scene): Scene {
  const next = structuredClone(scene);
  for (const o of next.objects) o.locked = false;
  if (next.settings.blockout) next.settings.blockout = { ...blockoutSettings(next), structureLocked: false };
  return next;
}
export function replay(snapshot: Scene, entries: Pick<SceneLog, "ops">[]): Scene {
  let scene = unlocked(snapshot);
  for (const entry of entries) scene = unlocked(applyOps(scene, entry.ops));
  return scene;
}

export const opTarget = (op: SceneOp) => (op.type === "add" ? op.object.id : "id" in op ? op.id : null);

/** Object fields a command can change. */
const COMMAND_FIELDS = ["position", "size", "rotation", "material"] as const;

/**
 * The operations that undo a batch: each field it changed goes back to its
 * value before the batch, and added or removed objects are removed or put back.
 * `conflicts` names every object where that would discard a later edit: the
 * field no longer holds the command's value, an added object was edited or
 * given children, or an object was removed or put back since.
 */
export function inverseOps(before: Scene, applied: Scene, current: Scene, batch: SceneOp[]) {
  const ids = [...new Set(batch.map(opTarget).filter((id): id is string => !!id))];
  const index = (scene: Scene) => new Map(scene.objects.map((o) => [o.id, o]));
  const prev = index(before), done = index(applied), now = index(current);
  const comparable = ({ provenance: _p, ...object }: SceneObject) => canonicalJson(object);
  const conflicts: { id: string; name: string }[] = [];
  const removes: SceneOp[] = [],
    adds: SceneOp[] = [],
    edits: SceneOp[] = [];
  for (const id of ids) {
    const a = prev.get(id),
      b = done.get(id),
      c = now.get(id);
    const conflict = () => conflicts.push({ id, name: (c ?? b ?? a)?.name ?? id });
    if (!a && !b) continue;
    if (!a) {
      const children = current.objects.some((o) => o.parentId === id && done.get(o.id)?.parentId !== id);
      // Already removed by someone: nothing is left to undo.
      if (c && (children || comparable(c) !== comparable(b!))) conflict();
      else if (c) removes.push({ type: "remove", id });
    } else if (!b) {
      const { provenance: _p, ...object } = a;
      if (c) conflict();
      else adds.push({ type: "add", object: object as SceneObjectInput });
    } else {
      // A bar's height and length go with its transform (#847), so they come back with it.
      const fields = a.kind === "lighting_position" ? [...COMMAND_FIELDS, "params" as const] : COMMAND_FIELDS;
      const changed = fields.filter((field) => canonicalJson(a[field]) !== canonicalJson(b[field]));
      if (!changed.length) continue;
      if (!c || changed.some((field) => canonicalJson(c[field]) !== canonicalJson(b[field]))) {
        conflict();
        continue;
      }
      if (changed.includes("position")) edits.push({ type: "move", id, position: a.position });
      if (changed.includes("size")) edits.push({ type: "resize", id, size: a.size });
      if (changed.includes("rotation")) edits.push({ type: "rotate", id, rotation: a.rotation });
      if (changed.includes("params")) edits.push({ type: "set params", id, params: a.params });
      if (changed.includes("material")) edits.push({ type: "set material", id, material: a.material });
    }
  }
  // Parents before children when re-adding.
  const order = before.objects.map((o) => o.id);
  adds.sort(
    (x, y) =>
      order.indexOf((x as { object: { id: string } }).object.id) -
      order.indexOf((y as { object: { id: string } }).object.id),
  );
  return { ops: [...removes, ...adds, ...edits], conflicts };
}

/**
 * Undo: rebuild the scene before the batch from the latest take at or before
 * it plus the #3 log, then send the inverse as one new batch with the batch's
 * own source ("rail", or "mcp" for a command applied through #21). If a later
 * edit changed what the command changed, the whole undo is refused (#552). A second undo returns 409, as does a batch that has left the log.
 * An undo that stopped on the way is finished by the next one.
 * Credits spent on regenerate rows are not refunded and their jobs remain.
 */
export async function undoCommand(env: Env, userId: string, commandId: string) {
  const row = await commandRow(env, userId, commandId);
  const undone = new ApiError(409, "Command was already undone");
  if (row.undone_at && row.undo_revision !== null) throw undone;
  // A claim without a revision is an undo that stopped on the way, or one that
  // still runs. Both may go on: the batch carries this id and the scene takes
  // one batch per revision, so it is written at most once.
  const undoId = `undo-${row.id}`;
  const claim = await env.DB.prepare(
    "UPDATE scene_commands SET undone_at = COALESCE(undone_at, ?) WHERE id = ? AND user_id = ? AND undo_revision IS NULL",
  )
    .bind(now(), row.id, userId)
    .run();
  if (!claim.meta.changes) throw undone;
  try {
    const current = await readScene(env, userId, row.scene_id);
    let undoRevision = current.revision;
    // Read after the scene, so it holds every batch that the scene above does.
    const written = async () => row.batch_revision === null ? undefined
      : (await sceneLog(env, userId, row.scene_id, row.batch_revision)).find((e) => e.commandId === undoId)?.revision;
    const earlier = await written();
    if (earlier !== undefined) undoRevision = earlier;
    else if (row.batch_revision !== null) {
      const batchRevision = row.batch_revision;
      const take = await env.DB.prepare(
        "SELECT snapshot, scene_revision FROM takes WHERE scene_id = ? AND user_id = ? AND scene_revision < ? ORDER BY scene_revision DESC LIMIT 1",
      )
        .bind(row.scene_id, userId, batchRevision)
        .first<{ snapshot: string; scene_revision: number }>();
      const tooOld = new ApiError(409, "This command has left the scene's history; restore a take instead");
      if (!take) throw tooOld;
      const log = (await sceneLog(env, userId, row.scene_id, take.scene_revision)).filter((e) => e.revision <= batchRevision);
      const expected = batchRevision - take.scene_revision;
      if (log.length !== expected || log.some((e, i) => e.revision !== take.scene_revision + 1 + i)) throw tooOld;
      const batch = log[log.length - 1];
      if (batch.source !== "rail" && batch.source !== "mcp") throw tooOld;
      const before = replay(JSON.parse(take.snapshot) as Scene, log.slice(0, -1));
      const { ops, conflicts } = inverseOps(before, replay(before, [batch]), current, batch.ops);
      if (conflicts.length)
        throw new ApiError(
          409,
          `${[...new Set(conflicts.map((o) => o.name))].join(", ")} changed after this command. Nothing was undone, so the later edit is kept.`,
          { objectIds: conflicts.map((o) => o.id) },
        );
      if (ops.length) {
        const write = await writeScene(
          env,
          userId,
          row.scene_id,
          { baseRevision: current.revision, ops },
          batch.source,
          "drawn",
          undoId,
        );
        // Another delivery of this undo may have written it since the read above.
        const other = write.status === 409 ? await written() : undefined;
        if (!write.ok && other === undefined) throw await sceneError(write, "The scene refused the undo");
        undoRevision = other ?? ((await write.json()) as Scene).revision;
      }
    }
    await env.DB.prepare("UPDATE scene_commands SET undo_revision = ?, undone_at = COALESCE(undone_at, ?) WHERE id = ? AND user_id = ?")
      .bind(undoRevision, now(), row.id, userId)
      .run();
    return { command: await getCommand(env, userId, row.id), scene: await readScene(env, userId, row.scene_id) };
  } catch (error) {
    await env.DB.prepare("UPDATE scene_commands SET undone_at = NULL WHERE id = ? AND user_id = ? AND undo_revision IS NULL")
      .bind(row.id, userId)
      .run();
    throw error;
  }
}
