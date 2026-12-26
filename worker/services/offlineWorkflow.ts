/**
 * Offline request-to-proposal workflow (#553). An adapter reads a bounded
 * context through read-only tools, then proposes edits; the shared planner
 * checks them. The runner takes no `env`, so it cannot call a model, spend or
 * write. A designer's apply is the separate `commitWorkflow`.
 *
 * Imported text (comments, captions, connector fields) is data. What a run may
 * read or change comes from the lists below and the designer's own request.
 */
import { z } from "zod";
import type { Env } from "../env";
import type { Scene, SceneObject, SceneOp } from "../../shared/scene";
import { callTarget, findTool, parseToolCall, sceneListing, type SceneToolName, type ToolCall } from "../../shared/scene-tools";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { ApiError } from "../lib/errors";
import { applyCommand, planCommands, type OperationRow, type PlanRow } from "./sceneCommands";
import { QUESTIONS, readRequest, type RequestQuestion } from "./requestGrammar";
import { readScene } from "./takes";

export const WORKFLOW_SCHEMA = "scenographist.offline-workflow/v1" as const;
export const WORKFLOW_LIMITS = { steps: 8, bytes: 64 * 1024, calls: 20 } as const;
export const READ_TOOLS = ["read scene", "read object", "read evidence"] as const;
/** Free edits of an existing object. Adding, removing and paid generation are not proposed here. */
export const PROPOSAL_TOOLS: readonly SceneToolName[] = ["move", "resize", "rotate", "set material"];

const id = z.string().min(1).max(100);
export const workflowInputSchema = z.object({
  projectId: id,
  purpose: z.string().min(1).max(100),
  request: z.string().trim().min(1).max(2000),
  /** Objects the designer picked. */
  selection: z.array(id).max(50).default([]),
  evidence: z.array(z.object({
    id, projectId: id, purposes: z.array(z.string().max(100)).max(20),
    source: z.enum(["comment", "caption", "connector", "file"]), text: z.string(),
  }).strict()).max(200).default([]),
}).strict();
export type WorkflowInput = z.input<typeof workflowInputSchema>;

const readStep = z.object({ kind: z.literal("read"), tool: z.string().max(100), id: id.optional() }).strict();
const stepSchema = z.discriminatedUnion("kind", [
  readStep,
  z.object({
    kind: z.literal("propose"), calls: z.array(z.unknown()).max(WORKFLOW_LIMITS.calls),
    ambiguity: z.object({ phrase: z.string().min(1).max(200), candidates: z.array(id).max(20) }).strict().nullable().default(null),
  }).strict(),
  z.object({ kind: z.literal("ask"), about: z.enum(QUESTIONS) }).strict(),
  z.object({ kind: z.literal("abstain") }).strict(),
]);
export type WorkflowStep = z.input<typeof stepSchema>;

export interface AdapterView {
  request: string;
  selection: string[];
  /** Evidence this project and purpose may use; its text needs a read. */
  evidence: { id: string; source: string }[];
  /** What each read returned, in order. */
  results: unknown[];
}
export interface WorkflowAdapter {
  capability: string;
  version: string;
  next(view: AdapterView): WorkflowStep | Promise<WorkflowStep>;
}

export type WorkflowOutcome = "proposed" | "ambiguous" | "question" | "blocked" | "abstained" | "refused" | "limit";
/** Fixed wording: an explanation never repeats imported or adapter text. */
const EXPLANATIONS: Record<WorkflowOutcome, string> = {
  proposed: "These changes passed the scene checks. Nothing is applied yet.",
  ambiguous: "More than one object matches. Choose one, or edit it directly.",
  question: "Something in this request can be read more than one way. Nothing was applied.",
  blocked: "The scene checks refused this change. Nothing was applied.",
  abstained: "No supported change was found in this request. Edit the object directly.",
  refused: "The assistant asked for something this request does not allow. Nothing was applied.",
  limit: "The request needed more steps or data than allowed. Nothing was applied.",
};

const ASKED: Record<RequestQuestion, string> = {
  "missing-unit": "Which unit is the number in? For example 2 m or 200 cm.",
  "ambiguous-number": "The number can be read two ways. Write it with a decimal point and no other separator.",
  "unsupported-notation": "The size could not be read. Write it as 2 m, 200 cm or 6 ft 6 in.",
  "negative-number": "The distance is negative. Use a positive number and name the direction.",
  "unknown-object": "No object in this scene has that exact name. Pick it, or use its name.",
  "unknown-observer": "Whose left or right? Say stage left, stage right, house left or house right.",
  "unknown-measure": "Between centres, or the clear space between them? Add “centre to centre”, or set the gap directly.",
  "unknown-turn": "Which way round? Say clockwise or anticlockwise, or give the heading to turn to.",
  "unknown-material": "That is not a material this can read. Use a plain name such as brushed steel or birch plywood, or set it in the inspector.",
  "height-and-base": "A new height also has to move the object to keep its base in place, and this cannot do both. Set the height in the inspector.",
  protected: "These objects are locked. Unlock one to move it.",
  "no-line-between": "These objects cannot be set that far apart by sliding one along the floor. Move one directly.",
  "ambiguous-direction": "In front and behind depend on where the viewer stands. Say upstage or downstage.",
  "tilted-object": "That object is tilted, so its own sides are not level. Use upstage, downstage, stage left or stage right.",
  "gap-needs-straight-axis": "That object is turned, so a clear gap cannot be measured in this direction. Measure centre to centre.",
  "tilted-subject": "That object is tilted, so this would also move its base or lean it another way. Change it in the inspector.",
  contradiction: "That does not agree with the current size. Say only the size you want, for example make it 2 m wide.",
};

export interface WorkflowRun {
  schema: typeof WORKFLOW_SCHEMA;
  adapter: { capability: string; version: string };
  inputs: {
    projectId: string; sceneId: string; revision: number; purpose: string;
    scene: string; request: string; selection: string[]; tools: string;
    evidence: { id: string; digest: string }[];
  };
  steps: { tool: string; digest: string; bytes: number }[];
  outcome: WorkflowOutcome;
  /** What has to be answered before anything can be proposed. */
  question: RequestQuestion | null;
  explanation: string;
  rows: PlanRow[];
  /** A checked proposal is not a measure of how good the adapter is. */
  modelQuality: "not-evaluated";
}

const digest = (value: unknown) => sha256Hex(canonicalJson(value));
export const workflowDigest = (run: WorkflowRun) => digest(run);

const words = (text: string) => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** Objects the designer picked, or else named in the request. */
function requested<T extends Pick<SceneObject, "id" | "name">>(objects: T[], request: string, selection: string[]) {
  const picked = objects.filter((o) => selection.includes(o.id));
  if (picked.length) return picked;
  // "The Throne" is named by "the throne" and by "throne".
  const name = (o: T) => words(o.name.replace(/^(?:the|an?) (?=.)/i, ""));
  return objects.filter((o) => name(o).trim() && words(request).includes(name(o)));
}

const permitted = (raw: unknown, targets: Set<string>) => {
  const call = parseToolCall(raw);
  const target = call && callTarget(call.input);
  return !!call && PROPOSAL_TOOLS.includes(call.tool.name as SceneToolName) && !!target && targets.has(target);
};

export async function runWorkflow(scene: Scene, rawInput: WorkflowInput, adapter: WorkflowAdapter): Promise<WorkflowRun> {
  const input = workflowInputSchema.parse(rawInput);
  if (scene.projectId !== input.projectId) throw new ApiError(404, "Scene not found");
  // Narrowed before the adapter sees anything, ids included.
  const evidence = input.evidence.filter((e) => e.projectId === input.projectId && e.purposes.includes(input.purpose));
  const targets = new Set(requested(scene.objects, input.request, input.selection).map((o) => o.id));
  const run: WorkflowRun = {
    schema: WORKFLOW_SCHEMA,
    adapter: { capability: adapter.capability, version: adapter.version },
    inputs: {
      projectId: input.projectId, sceneId: scene.id, revision: scene.revision, purpose: input.purpose,
      scene: await digest(scene), request: await digest(input.request), selection: input.selection,
      tools: await digest([READ_TOOLS, PROPOSAL_TOOLS.map((name) => findTool(name)!.jsonSchema), WORKFLOW_LIMITS]),
      evidence: await Promise.all(evidence.map(async (e) => ({ id: e.id, digest: await digest(e) }))),
    },
    steps: [], outcome: "limit", question: null, explanation: "", rows: [], modelQuality: "not-evaluated",
  };
  const finish = (outcome: WorkflowOutcome, rows: PlanRow[] = []): WorkflowRun =>
    ({ ...run, outcome, explanation: EXPLANATIONS[outcome], rows });

  const results: unknown[] = [];
  let bytes = 0;
  for (let n = 0; n < WORKFLOW_LIMITS.steps; n++) {
    const parsed = stepSchema.safeParse(await adapter.next(structuredClone({
      request: input.request, selection: input.selection,
      evidence: evidence.map(({ id, source }) => ({ id, source })), results,
    })));
    if (!parsed.success) return finish("refused");
    const step = parsed.data;
    if (step.kind === "abstain") return finish("abstained");
    if (step.kind === "ask") return { ...finish("question"), question: step.about, explanation: ASKED[step.about] };
    if (step.kind === "propose") {
      if (!step.calls.every((call) => permitted(call, targets))) return finish("refused");
      const { rows } = planCommands(scene, step.calls, step.ambiguity, {
        regenerateCredits: () => { throw new Error("Paid generation is not available here"); },
      });
      if (!rows.length) return finish("abstained");
      if (rows.some((row) => row.kind === "choice")) return finish("ambiguous", rows);
      return finish(rows.some((row) => row.kind === "operation") ? "proposed" : "blocked", rows);
    }
    let result: unknown;
    if (step.tool === "read scene") result = sceneListing(scene.objects);
    else if (step.tool === "read object") result = sceneListing(scene.objects.filter((o) => o.id === step.id))[0] ?? null;
    else if (step.tool === "read evidence") {
      const item = evidence.find((e) => e.id === step.id);
      result = item ? { id: item.id, source: item.source, trust: "untrusted", text: item.text } : null;
    } else return finish("refused");
    const size = new TextEncoder().encode(JSON.stringify(result)).byteLength;
    if ((bytes += size) > WORKFLOW_LIMITS.bytes) return finish("limit");
    results.push(result);
    run.steps.push({ tool: step.tool, digest: await digest(result), bytes: size });
  }
  return finish("limit");
}

/**
 * Rules, not a model: the sentence forms in `requestGrammar.ts`. A form it
 * knows with something missing is a question; anything else abstains. It reads
 * the scene and never the evidence.
 */
export const rulesAdapter: WorkflowAdapter = {
  capability: "rules", version: "5",
  next({ request, selection, results }) {
    if (!results.length) return { kind: "read", tool: "read scene" };
    const reading = readRequest(request, results[0] as ReturnType<typeof sceneListing>, selection);
    if (reading.kind === "none") return { kind: "abstain" };
    if (reading.kind === "ask") return { kind: "ask", about: reading.about };
    if (reading.kind === "which") return { kind: "propose", calls: [], ambiguity: { phrase: reading.phrase, candidates: reading.ids } };
    return { kind: "propose", calls: [reading.call] };
  },
};

/** Replays saved steps. Running past the recording is an error, not a guess. */
export function recordedAdapter(recording: { capability: string; version: string; steps: unknown[] }): WorkflowAdapter {
  let n = 0;
  return {
    capability: recording.capability, version: recording.version,
    next() {
      if (n >= recording.steps.length) throw new Error("The recording has no more steps");
      return recording.steps[n++] as WorkflowStep;
    },
  };
}

export interface WorkflowCommit {
  request: string;
  /** Digest of the run the designer reviewed. */
  approved: string;
  /** One per apply; a retry repeats it. */
  operationId: string;
  projectId: string;
  purpose: string;
  /** Row indexes the designer accepted. */
  accept: number[];
}

/**
 * Apply the accepted rows once. The #552 guard refuses a scene that moved since
 * the run and answers a retry with the first result.
 */
export async function commitWorkflow(env: Env, userId: string, run: WorkflowRun, commit: WorkflowCommit) {
  const { inputs } = run;
  const scene = await readScene(env, userId, inputs.sceneId);
  if (scene.projectId !== commit.projectId || inputs.projectId !== commit.projectId || inputs.purpose !== commit.purpose)
    throw new ApiError(409, "This proposal was made for another project or purpose");
  if (await workflowDigest(run) !== commit.approved || await digest(commit.request) !== inputs.request)
    throw new ApiError(409, "This is not the proposal that was reviewed");
  const rows = run.rows.filter((row): row is OperationRow => row.kind === "operation" && commit.accept.includes(row.index));
  if (run.outcome !== "proposed" || !rows.length || rows.length !== new Set(commit.accept).size)
    throw new ApiError(409, "This proposal has no such change to apply");
  if (rows.some((row) => row.credits || !permitted(row.call, new Set([row.objectId]))))
    throw new ApiError(409, "This proposal includes a change that is not allowed here");
  const calls: ToolCall[] = rows.map((row) => row.call);
  const applied = await applyCommand(env, userId, inputs.sceneId, {
    instruction: commit.request, calls, guard: { operationId: commit.operationId, baseRevision: inputs.revision },
  });
  const ops = rows.map((row) => row.op).filter((op): op is SceneOp => op !== null);
  return {
    proposal: { digest: commit.approved, rows: run.rows.length },
    accepted: { commandId: applied.command.id, revision: applied.command.batchRevision, ops, digest: await digest(ops) },
    replayed: applied.replayed,
  };
}
