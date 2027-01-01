/**
 * Stateless MCP (Streamable HTTP, JSON responses) over the #11 scene tools.
 *
 * tools/list is the shared/scene-tools.ts registry (each input schema plus a
 * sceneId) and the MCP tools: list_scenes, get_scene, get_object,
 * changes_since and submit_ops, apply_proposal for the paid second step, and
 * return_changes and report_changes for the Live link exchange (#1126).
 * Every edit goes through applyCommand in worker/services/sceneCommands.ts
 * with source "mcp": the same plan, ownership check, one batch through the
 * scene's Durable Object (#3 log), the same take (createTake, #10) and the same
 * scene_commands row the Console undoes. No operation is reimplemented here,
 * no validator rule is re-checked and no applied operation is stored here.
 */
import type { Env, Variables } from "../../env";
import type { Scene, SceneLog } from "../../../shared/scene";
import {
  callRefs,
  callTarget,
  findTool,
  sceneTools,
  toolCallSchema,
  type SceneTool,
  type ToolCall,
} from "../../../shared/scene-tools";
import { sceneRequest } from "../scene";
import { readScene as readSceneSnapshot } from "../takes";
import { liveScene } from "../../db/deleted";
import {
  applyCommand,
  planCommands,
  planContext,
  type AppliedCommand,
  type BlockedRow,
  type OperationRow,
} from "../sceneCommands";
import {
  appliedProposal,
  applyProposal,
  createProposal,
  getProposal,
  mcpInstruction,
  proposalPrices,
  tokenMaySpend,
  type AppliedProposal,
  type ProposalRow,
} from "./proposals";
import { receiveReturn, recordReport } from "./liveExchange";
import type { LinkConflict } from "./linkState";
import { ApiError } from "../../lib/errors";
import { id as prefixedId, now } from "../../lib/ids";

export const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26"];
export const SERVER_INFO = { name: "scenographist", version: "0.2.0" };

interface Caller {
  env: Env;
  userId: string;
  token: NonNullable<Variables["apiToken"]>;
  /** Counts a call that starts paid work against the limit for generation requests. */
  admit?: () => Promise<void>;
}

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/** The HTTP transport turns a valid OAuth scope refusal into a challenge. */
export class OAuthWriteScopeRequired extends Error {
  constructor(readonly requestId: string | number | null) {
    super("This tool needs the scenes:write scope");
  }
}

/** A tool-level failure: returned as a result with isError, per the MCP spec. */
class ToolError extends Error {
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

const sceneIdJson = { type: "string", minLength: 1, maxLength: 200, description: "Scene id" };
const sceneArg = { sceneId: sceneIdJson };
const callJson = {
  type: "object",
  properties: {
    tool: { type: "string", enum: sceneTools.map((t) => t.name) },
    input: { type: "object", description: "The input of that scene tool, as tools/list gives it (without sceneId)" },
  },
  required: ["tool", "input"],
  additionalProperties: false,
};

/** A registry tool's MCP input schema: its own JSON Schema plus sceneId. */
export function sceneToolSchema(tool: SceneTool) {
  const schema = tool.jsonSchema as { properties: Record<string, unknown>; required: string[] };
  return {
    ...tool.jsonSchema,
    properties: { sceneId: sceneIdJson, ...schema.properties },
    required: ["sceneId", ...schema.required],
  };
}

const mcpTools = [
  {
    name: "list_scenes",
    description: "List the scenes this token can read, with their revisions. Free.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_scene",
    description:
      "Get one scene as JSON: objects with position and size in metres, status, provenance ('exact' or 'visual only') and the scene revision. Free.",
    inputSchema: { type: "object", properties: sceneArg, required: ["sceneId"], additionalProperties: false },
  },
  {
    name: "get_object",
    description: "Get one object of a scene. Free.",
    inputSchema: {
      type: "object",
      properties: { ...sceneArg, objectId: { type: "string", minLength: 1, maxLength: 100 } },
      required: ["sceneId", "objectId"],
      additionalProperties: false,
    },
  },
  {
    name: "changes_since",
    description:
      "Batches accepted since a revision, read from the scene log. Without `since`, everything this token has not read yet. Returns resync: true when the revision is older than the log; then call get_scene. Free.",
    inputSchema: {
      type: "object",
      properties: { ...sceneArg, since: { type: "integer", minimum: 0 } },
      required: ["sceneId"],
      additionalProperties: false,
    },
  },
  {
    name: "submit_ops",
    description:
      "Submit scene tool calls made against baseRevision, applied as one batch. If an object a call touches changed in the scene since then, nothing is applied and a conflict naming the objects is returned. A batch with a regenerate call is priced and proposed, not applied.",
    inputSchema: {
      type: "object",
      properties: {
        ...sceneArg,
        baseRevision: { type: "integer", minimum: 0 },
        calls: { type: "array", minItems: 1, maxItems: 50, items: callJson },
      },
      required: ["sceneId", "baseRevision", "calls"],
      additionalProperties: false,
    },
  },
  {
    name: "return_changes",
    description:
      "Return edits made in your application to a published take, as a scenographist.external-return/1 document (sentDigest is the publication's digest). Nothing in the scene changes: the owner compares and accepts or rejects them in Scenographist. Sending the same changes again stores nothing new and returns their status. Leaving an object out never deletes it. Free.",
    inputSchema: {
      type: "object",
      properties: { ...sceneArg, document: { type: "object", description: "scenographist.external-return/1" } },
      required: ["sceneId", "document"],
      additionalProperties: false,
    },
  },
  {
    name: "report_changes",
    description:
      "Report what your application did with a scene revision this token has read. Shown to the owner as the application's own report. Changes nothing in the scene. Free.",
    inputSchema: {
      type: "object",
      properties: {
        ...sceneArg,
        revision: { type: "integer", minimum: 0 },
        application: { type: "string", minLength: 1, maxLength: 60 },
        version: { type: "string", minLength: 1, maxLength: 40 },
        result: { type: "string", enum: ["applied", "partly", "failed"] },
      },
      required: ["sceneId", "revision", "application", "version", "result"],
      additionalProperties: false,
    },
  },
  {
    name: "apply_proposal",
    description:
      "Second step of a paid call: apply the rows of a proposal (indexes; all when omitted) and spend its credits. Only a token created with 'allow spending' may apply; for any other token the user approves the proposal in Scenographist and this returns its status. If the price changed, nothing starts: make the call again for a new proposal. Rows that did not start are listed in notStarted and wait in the proposal restProposalId.",
    inputSchema: {
      type: "object",
      properties: {
        proposalId: { type: "string", minLength: 1, maxLength: 100 },
        rows: { type: "array", minItems: 1, items: { type: "integer", minimum: 0 } },
      },
      required: ["proposalId"],
      additionalProperties: false,
    },
  },
];
export const MCP_TOOL_NAMES = mcpTools.map((t) => t.name);

export function toolList() {
  return [
    ...mcpTools,
    ...sceneTools.map((t) => ({
      name: t.name,
      description: `${t.description} ${t.spendsCredits ? "Two-step: the first call returns the cost in credits and changes nothing." : "Free."}`,
      inputSchema: sceneToolSchema(t),
    })),
  ];
}

function str(args: Record<string, unknown>, key: string) {
  const value = args[key];
  if (typeof value !== "string" || !value) throw new RpcError(-32602, `${key} must be a non-empty string`);
  return value;
}
function int(args: Record<string, unknown>, key: string) {
  const value = args[key];
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new RpcError(-32602, `${key} must be a non-negative integer`);
  return value as number;
}

/** ApiErrors from the services become tool errors carrying the status and the validator's violations. */
async function service<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof ApiError)
      throw new ToolError(e.message, {
        status: e.status,
        ...(e.details !== undefined ? { violations: e.details } : {}),
      });
    throw e;
  }
}

/** Tools a read-only token may call (#142). Everything else can change a scene. */
export const READ_TOOLS: ReadonlySet<string> = new Set(["list_scenes", "get_scene", "get_object", "changes_since"]);

/** What a token may do (#142): read or write, on all scenes, one project or one scene. */
interface TokenGrant {
  access: "read" | "write";
  projectId: string | null;
}
const grants = new WeakMap<Caller, Promise<TokenGrant>>();
/** Read per request from the token row, so a changed grant applies on the next call. */
function tokenGrant(caller: Caller): Promise<TokenGrant> {
  let grant = grants.get(caller);
  if (!grant) {
    grant = caller.env.DB.prepare(
      `SELECT access, project_id FROM api_tokens
       WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
    )
      .bind(caller.token.id, caller.userId, new Date().toISOString())
      .first<{ access: string; project_id: string | null }>()
      .then((row) => {
        if (!row) throw new ToolError("Connector access ended", { status: 401 });
        return { access: row.access === "write" ? "write" : "read", projectId: row.project_id };
      });
    grants.set(caller, grant);
  }
  return grant;
}

/**
 * A scene-limited token reaches only its scene, a project-limited token only
 * that project's scenes; anything else is 404, like another user's scene.
 */
async function checkSceneScope(caller: Caller, sceneId: string) {
  if (caller.token.sceneId && caller.token.sceneId !== sceneId) throw new ToolError("Scene not found", { status: 404 });
  const { projectId } = await tokenGrant(caller);
  if (!projectId) return;
  const inProject = await caller.env.DB.prepare("SELECT 1 AS ok FROM scenes WHERE id = ? AND user_id = ? AND project_id = ?")
    .bind(sceneId, caller.userId, projectId)
    .first();
  if (!inProject) throw new ToolError("Scene not found", { status: 404 });
}

async function readScene(caller: Caller, sceneId: string): Promise<Scene> {
  await checkSceneScope(caller, sceneId);
  return service(() => readSceneSnapshot(caller.env, caller.userId, sceneId));
}

async function readLog(caller: Caller, sceneId: string, since: number, objectId?: string): Promise<SceneLog[]> {
  const query = new URLSearchParams({ since: String(since) });
  if (objectId) query.set("objectId", objectId);
  const response = await sceneRequest(caller.env, caller.userId, sceneId, `/log?${query}`);
  if (!response.ok) throw new ToolError("Could not read the scene history", { status: response.status });
  return (await response.json()) as SceneLog[];
}

/** Record what the tool has read: last_seen_at and the last revision. */
async function touchLink(caller: Caller, sceneId: string, revision: number) {
  await caller.env.DB.prepare(
    `INSERT INTO scene_links (id, user_id, scene_id, token_id, client_kind, last_seen_at, last_revision)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (token_id, scene_id) DO UPDATE SET
       last_seen_at = excluded.last_seen_at,
       last_revision = MAX(scene_links.last_revision, excluded.last_revision)`,
  )
    .bind(prefixedId("link"), caller.userId, sceneId, caller.token.id, caller.token.clientKind, now(), revision)
    .run();
}

async function setConflicts(caller: Caller, sceneId: string, conflicts: LinkConflict[]) {
  await caller.env.DB.prepare("UPDATE scene_links SET conflicts = ? WHERE token_id = ? AND scene_id = ?")
    .bind(JSON.stringify(conflicts), caller.token.id, sceneId)
    .run();
}

/**
 * Record a refused write's conflicts (#141). A refusal is not an exchange:
 * last_seen_at, which the Connect directory shows as the last successful
 * exchange, and last_revision stay as the last read or applied write left
 * them. A token that never read the scene gets a link row with no exchange.
 */
async function recordRefusal(caller: Caller, sceneId: string, conflicts: LinkConflict[]) {
  await caller.env.DB.prepare(
    `INSERT INTO scene_links (id, user_id, scene_id, token_id, client_kind, last_seen_at, last_revision, conflicts)
     VALUES (?, ?, ?, ?, ?, NULL, 0, ?)
     ON CONFLICT (token_id, scene_id) DO UPDATE SET conflicts = excluded.conflicts`,
  )
    .bind(prefixedId("link"), caller.userId, sceneId, caller.token.id, caller.token.clientKind, JSON.stringify(conflicts))
    .run();
}

/** What a person can compare: the scene's value and the one the tool sent (#1126). */
const COMPARED = ["name", "position", "size", "rotation", "material", "visible", "locked"] as const;
function conflictFields(scene: Scene, calls: ToolCall[], objectId: string): LinkConflict["fields"] {
  const object = scene.objects.find((o) => o.id === objectId);
  if (!object) return [];
  const sent = Object.assign({}, ...calls.filter((c) => callTarget(c.input) === objectId).map((c) => c.input)) as Record<string, unknown>;
  return COMPARED.filter((field) => sent[field] !== undefined).map((field) => ({ field, scene: object[field], tool: sent[field] }));
}

/** Validate calls against the registry; the provenance tag and unknown keys are refused by the strict schemas. */
function parseCalls(raw: unknown[]): ToolCall[] {
  return raw.map((value, index) => {
    const call = toolCallSchema.safeParse(value);
    if (!call.success)
      throw new ToolError(`Invalid call at index ${index}`, { status: 400, issues: call.error.issues });
    const input = findTool(call.data.tool)!.input.safeParse(call.data.input);
    if (!input.success)
      throw new ToolError(`Invalid input for ${call.data.tool} at index ${index}`, {
        status: 400,
        issues: input.error.issues,
      });
    return call.data;
  });
}

const rowView = (r: Omit<OperationRow, "op" | "kind">) => ({
  index: r.index,
  tool: r.tool,
  objectId: r.objectId,
  objectName: r.objectName,
  summary: r.summary,
  changes: r.changes,
  cost: r.free ? "free" : { credits: r.credits },
});

/**
 * Run calls through the #11 service. Free calls apply at once and report
 * "free". A batch with a paid call is planned and priced, stored as a
 * proposal and changes nothing; blocked rows return the validator's reason.
 */
async function runCalls(caller: Caller, sceneId: string, calls: ToolCall[]) {
  const scene = await readScene(caller, sceneId);
  const paid = calls.some((c) => findTool(c.tool)!.spendsCredits);
  if (paid) {
    const context = await planContext(caller.env, caller.userId, scene, calls);
    const { rows } = planCommands(scene, calls, null, context);
    const blocked = rows.filter((r): r is BlockedRow => r.kind === "blocked");
    if (blocked.length)
      throw new ToolError(blocked[0].reason, {
        status: 422,
        violations: blocked.map(
          (b) => b.violation ?? { code: "invalid-operation", message: b.reason, objectIds: [b.objectId] },
        ),
      });
    const planned: ProposalRow[] = rows
      .filter((r): r is OperationRow => r.kind === "operation")
      .map(({ op: _op, kind: _kind, ...r }) => r);
    const proposal = await createProposal(caller.env, {
      userId: caller.userId,
      sceneId,
      tokenId: caller.token.id,
      clientKind: caller.token.clientKind,
      // As previewed: a placed piece keeps the place it was shown at, whatever is approved with it or changes later.
      calls: planned.map((r) => r.call),
      rows: planned,
      revision: scene.revision,
    });
    await touchLink(caller, sceneId, scene.revision);
    const maySpend = await tokenMaySpend(caller.env, caller.token.id);
    return {
      applied: false,
      proposalId: proposal.id,
      revision: scene.revision,
      cost: { credits: proposal.credits },
      rows: planned.map(rowView),
      confirm: maySpend
        ? "Call apply_proposal with this proposalId (and optionally the row indexes) to apply and spend the credits."
        : "This token may not spend credits. The user approves this proposal in Scenographist; apply_proposal returns its status.",
    };
  }
  const result = await service(() =>
    applyCommand(
      caller.env,
      caller.userId,
      sceneId,
      { instruction: mcpInstruction(caller.token.clientKind, calls), calls },
      { source: "mcp" },
    ),
  );
  return commandResult(caller, sceneId, result);
}

/** The paid rows that did not start, only when there are any. */
const notStarted = (result: Pick<AppliedCommand, "notStarted"> & Partial<AppliedProposal>) =>
  result.notStarted.length ? { notStarted: result.notStarted, restProposalId: result.restProposalId ?? null } : {};

async function commandResult(caller: Caller, sceneId: string, result: Awaited<ReturnType<typeof applyCommand>> & Partial<AppliedProposal>) {
  const after = await readScene(caller, sceneId);
  await touchLink(caller, sceneId, after.revision);
  const touched = new Set(result.rows.map((r) => r.objectId));
  return {
    applied: true,
    revision: after.revision,
    cost: result.command.creditsCharged ? { credits: result.command.creditsCharged } : "free",
    commandId: result.command.id,
    takeId: result.takeId,
    jobs: result.jobs,
    rows: result.rows.map(rowView),
    ...notStarted(result),
    objects: after.objects.filter((o) => touched.has(o.id)),
  };
}

async function callTool(
  caller: Caller,
  name: string,
  args: Record<string, unknown>,
  requestId: string | number | null,
): Promise<unknown> {
  if (!MCP_TOOL_NAMES.includes(name) && !findTool(name)) throw new RpcError(-32602, `Unknown tool: ${name}`);
  const grant = await tokenGrant(caller);
  if (grant.access === "read" && !READ_TOOLS.has(name)) {
    if (caller.token.oauthClientId) throw new OAuthWriteScopeRequired(requestId);
    throw new ToolError("This token is read-only. Create a write token in Live link to change scenes.", { status: 403 });
  }
  if (name === "list_scenes") {
    const binds: unknown[] = [caller.token.id, caller.userId];
    if (caller.token.sceneId) binds.push(caller.token.sceneId);
    if (grant.projectId) binds.push(grant.projectId);
    const { results } = await caller.env.DB.prepare(
      `SELECT id, project_id, title, discipline, revision, updated_at,
              (SELECT r.offered_revision FROM live_link_receivers r LEFT JOIN scene_links l ON l.token_id = r.token_id AND l.scene_id = r.scene_id
                WHERE r.scene_id = scenes.id AND r.token_id = ? AND r.offered_revision > COALESCE(l.last_revision, 0)) AS offered_revision FROM scenes
        WHERE user_id = ? AND ${liveScene("scenes.id")} ${caller.token.sceneId ? "AND id = ?" : ""} ${grant.projectId ? "AND project_id = ?" : ""}
        ORDER BY updated_at DESC`,
    )
      .bind(...binds)
      .all<Record<string, unknown>>();
    return {
      scenes: results.map((r) => ({
        id: r.id,
        projectId: r.project_id,
        title: r.title,
        discipline: r.discipline,
        revision: r.revision,
        updatedAt: r.updated_at,
        /** The owner pushed changes up to here and this token has not read them. */
        ...(r.offered_revision ? { pushedRevision: r.offered_revision } : {}),
      })),
    };
  }
  if (name === "get_scene") {
    const sceneId = str(args, "sceneId");
    const scene = await readScene(caller, sceneId);
    await touchLink(caller, sceneId, scene.revision);
    return scene;
  }
  if (name === "get_object") {
    const sceneId = str(args, "sceneId");
    const objectId = str(args, "objectId");
    const scene = await readScene(caller, sceneId);
    const object = scene.objects.find((o) => o.id === objectId);
    if (!object) throw new ToolError("Object not found", { status: 404 });
    return { revision: scene.revision, object };
  }
  if (name === "changes_since") {
    const sceneId = str(args, "sceneId");
    const asked = args.since === undefined ? null : int(args, "since");
    const scene = await readScene(caller, sceneId);
    const since = asked ?? (await caller.env.DB.prepare("SELECT last_revision FROM scene_links WHERE token_id = ? AND scene_id = ?")
      .bind(caller.token.id, sceneId).first<{ last_revision: number }>())?.last_revision ?? 0;
    const batches = await readLog(caller, sceneId, since);
    // The log is capped; a gap between `since` and its oldest entry means the
    // tool cannot replay to the current revision and must re-read the scene.
    const resync = since < scene.revision && (batches.length === 0 || batches[0].revision !== since + 1);
    await touchLink(caller, sceneId, scene.revision);
    return { revision: scene.revision, resync, batches: resync ? [] : batches };
  }
  if (name === "submit_ops") {
    const sceneId = str(args, "sceneId");
    const baseRevision = int(args, "baseRevision");
    if (!Array.isArray(args.calls) || !args.calls.length || args.calls.length > 50)
      throw new RpcError(-32602, "calls must be an array of 1 to 50 scene tool calls");
    await checkSceneScope(caller, sceneId);
    const calls = parseCalls(args.calls);
    const scene = await readScene(caller, sceneId);
    // Both refusals carry the scene's current revision (#142), so a client can
    // re-read changes_since from it instead of guessing.
    if (baseRevision > scene.revision)
      throw new ToolError(`baseRevision ${baseRevision} is ahead of the scene, which is at revision ${scene.revision}`, {
        status: 409,
        baseRevision,
        currentRevision: scene.revision,
      });
    const touched = [...new Set(calls.flatMap((c) => callRefs(c.input)))];
    const conflicts: { objectId: string; objectName: string }[] = [];
    if (baseRevision < scene.revision)
      for (const objectId of touched)
        if ((await readLog(caller, sceneId, baseRevision, objectId)).length)
          conflicts.push({
            objectId,
            objectName: scene.objects.find((o) => o.id === objectId)?.name ?? objectId,
          });
    if (conflicts.length) {
      await recordRefusal(caller, sceneId, conflicts.map((c) => ({ ...c, fields: conflictFields(scene, calls, c.objectId) })));
      throw new ToolError(
        `Conflict: ${conflicts.map((c) => c.objectName).join(", ")} changed in the scene since revision ${baseRevision}. The scene is at revision ${scene.revision}. Nothing was applied.`,
        { status: 409, conflict: conflicts, baseRevision, currentRevision: scene.revision },
      );
    }
    // Untouched objects may have changed; the #11 service re-plans against
    // the current scene and the Durable Object validates the batch as a whole.
    const result = await runCalls(caller, sceneId, calls);
    await setConflicts(caller, sceneId, []);
    return result;
  }
  if (name === "return_changes") {
    const sceneId = str(args, "sceneId");
    if (!args.document || typeof args.document !== "object" || Array.isArray(args.document))
      throw new RpcError(-32602, "document must be an object");
    await checkSceneScope(caller, sceneId);
    const received = await service(() => receiveReturn(caller.env, {
      userId: caller.userId, tokenId: caller.token.id, clientKind: caller.token.clientKind, sceneId,
    }, args.document));
    // Returning is not reading: the revision this token has read stays as it was.
    await touchLink(caller, sceneId, 0);
    return { ...received, applied: false };
  }
  if (name === "report_changes") {
    const sceneId = str(args, "sceneId");
    const revision = int(args, "revision");
    const application = str(args, "application").trim(), version = str(args, "version").trim(), result = args.result;
    if (!application || application.length > 60 || !version || version.length > 40)
      throw new RpcError(-32602, "application (60) and version (40) must be short names");
    if (result !== "applied" && result !== "partly" && result !== "failed")
      throw new RpcError(-32602, "result must be applied, partly or failed");
    await checkSceneScope(caller, sceneId);
    await service(() => recordReport(caller.env, { userId: caller.userId, tokenId: caller.token.id, sceneId }, { revision, application, version, result }));
    return { recorded: true };
  }
  if (name === "apply_proposal") {
    const proposalId = str(args, "proposalId");
    const rows = args.rows;
    if (rows !== undefined && (!Array.isArray(rows) || rows.some((r) => !Number.isSafeInteger(r) || r < 0)))
      throw new RpcError(-32602, "rows must be an array of non-negative integers");
    const proposal = await service(() => getProposal(caller.env, caller.userId, proposalId));
    if (proposal.tokenId !== caller.token.id) throw new ToolError("Proposal not found", { status: 404 });
    await checkSceneScope(caller, proposal.sceneId);
    const earlier = proposal.status === "applied" && (await service(() => appliedProposal(caller.env, caller.userId, proposal)));
    if (earlier)
      return { applied: true, proposalId, status: "applied", commandId: proposal.commandId, jobs: earlier.jobs, ...notStarted(earlier) };
    if (proposal.status === "rejected")
      throw new ToolError("The user rejected this proposal; nothing was applied", { status: 409, proposal: "rejected" });
    if (proposal.expiredReason)
      throw new ToolError(`${proposal.expiredReason} Nothing was applied.`, { status: 409, proposal: "expired" });
    if (!(await tokenMaySpend(caller.env, caller.token.id)))
      throw new ToolError("Waiting for the user to approve this proposal in Scenographist; this token may not spend credits", {
        status: 403,
        proposalId,
        approval: "pending",
      });
    const result = await service(() => applyProposal(caller.env, caller.userId, proposalId, {
      rows: rows as number[] | undefined,
      prices: proposalPrices(proposal, rows as number[] | undefined),
      admit: caller.admit,
      tokenId: caller.token.id,
    }));
    return { proposalId, ...(await commandResult(caller, proposal.sceneId, result)) };
  }
  const { sceneId: rawSceneId, ...input } = args;
  const sceneId = str({ sceneId: rawSceneId }, "sceneId");
  await checkSceneScope(caller, sceneId);
  return runCalls(caller, sceneId, parseCalls([{ tool: name, input }]));
}

function toolResult(value: unknown, isError = false) {
  // Scene scopes authorize scene data, not direct reads from the media store.
  // Apply the same projection to snapshots, changes and both MCP result formats.
  const mediaPath = /^(?:\/api\/assets\/)?users\/[^/]+\/|^quarantine\/project-media\//;
  const text = JSON.stringify(value ?? null, (_key, entry: unknown) =>
    typeof entry === "string" && mediaPath.test(entry) ? null : entry);
  return {
    content: [{ type: "text", text }],
    structuredContent: JSON.parse(text) as unknown,
    ...(isError ? { isError: true } : {}),
  };
}

/** Handle one JSON-RPC message. Returns null for notifications. */
export async function handleRpc(
  caller: Caller,
  message: unknown,
): Promise<Record<string, unknown> | null> {
  const req = message as RpcRequest;
  if (
    !req ||
    typeof req !== "object" ||
    Array.isArray(req) ||
    req.jsonrpc !== "2.0" ||
    typeof req.method !== "string"
  )
    return {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid request" },
    };
  const isNotification = req.id === undefined;
  try {
    let result: unknown;
    const params = (req.params ?? {}) as Record<string, unknown>;
    switch (req.method) {
      case "initialize": {
        const requested = params.protocolVersion;
        result = {
          protocolVersion:
            typeof requested === "string" && SUPPORTED_PROTOCOLS.includes(requested)
              ? requested
              : SUPPORTED_PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            "Scene tools for Scenographist, the same ones the in-app command rail uses. Lengths are metres, rotations degrees. Read a scene with get_scene; pass its revision as baseRevision to submit_ops for conflict detection. regenerate spends credits and is two-step: the first call returns the cost and changes nothing.",
        };
        break;
      }
      case "ping":
        result = {};
        break;
      case "tools/list": {
        // A read-only token is offered only the tools it may call.
        const { access } = await tokenGrant(caller);
        result = { tools: access === "read" ? toolList().filter((t) => READ_TOOLS.has(t.name)) : toolList() };
        break;
      }
      case "tools/call": {
        const name = params.name;
        if (typeof name !== "string")
          throw new RpcError(-32602, "name must be a string");
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        if (typeof args !== "object" || Array.isArray(args))
          throw new RpcError(-32602, "arguments must be an object");
        try {
          result = toolResult(await callTool(caller, name, args, req.id ?? null));
        } catch (e) {
          if (e instanceof ToolError)
            result = toolResult({ error: e.message, details: e.details }, true);
          else throw e;
        }
        break;
      }
      default:
        if (req.method.startsWith("notifications/")) return null;
        throw new RpcError(-32601, `Method not found: ${req.method}`);
    }
    return isNotification ? null : { jsonrpc: "2.0", id: req.id, result };
  } catch (e) {
    if (isNotification) return null;
    if (e instanceof OAuthWriteScopeRequired) throw e;
    if (e instanceof RpcError)
      return {
        jsonrpc: "2.0",
        id: req.id ?? null,
        error: { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) },
      };
    console.error("MCP request failed", e);
    return {
      jsonrpc: "2.0",
      id: req.id ?? null,
      error: { code: -32603, message: "Internal error" },
    };
  }
}
