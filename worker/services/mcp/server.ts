/**
 * Stateless MCP (Streamable HTTP, JSON responses) over the #11 scene tools.
 *
 * tools/list comes from ./tools.ts: the shared/scene-tools.ts registry (each
 * input schema plus a sceneId) and the MCP tools beside it.
 * Every edit goes through applyCommand in worker/services/sceneCommands.ts
 * with source "mcp": the same plan, ownership check, one batch through the
 * scene's Durable Object (#3 log), the same take (createTake, #10) and the same
 * scene_commands row the Console undoes. No operation is reimplemented here,
 * no validator rule is re-checked and no applied operation is stored here.
 */
import type { Scene, SceneLog } from "../../../shared/scene";
import {
  callRefs,
  callTarget,
  findTool,
  generateObjectTool,
  toolCallSchema,
  type ConnectorCall,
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
import {
  allows,
  checkSceneScope,
  int,
  invalidInput,
  OAuthScopeRequired,
  parseArgs,
  requireScope,
  service,
  str,
  tokenGrant,
  ToolError,
  type Caller,
} from "./access";
import { toolList, toolNamed } from "./tools";
import { isWorkspaceTool, runWorkspaceTool } from "./workspaceTools";
import { receiveReturn, recordReport } from "./liveExchange";
import type { LinkConflict } from "./linkState";
import { id as prefixedId, now } from "../../lib/ids";

/** Newest first: a client that asks for anything else is offered the first. */
export const SUPPORTED_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26"];
export const SERVER_INFO = { name: "scenographist", title: "Scenographist", version: "0.3.0" };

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
async function runCalls(caller: Caller, sceneId: string, calls: ConnectorCall[]) {
  const scene = await readScene(caller, sceneId);
  const paid = calls.some((c) => (findTool(c.tool) ?? generateObjectTool).spendsCredits);
  if (paid) {
    const context = await planContext(caller.env, caller.userId, scene, calls, "mcp");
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

/**
 * Paid work the price table has no row for (#1288). It is refused, never
 * guessed: no proposal, no job and no charge. When pricing.ts gains a row for
 * one of these, turn it into a proposal here.
 */
const NOT_PRICED = {
  generate_scene:
    "Making a whole scene from a prompt has no price yet, so it cannot be proposed. Nothing was made or spent. Use create_scene, then add or generate_object.",
  render_still: "Rendering a still has no price yet, so it cannot be proposed. Nothing was made or spent.",
} as const;
const notPriced = (name: keyof typeof NOT_PRICED) => new ToolError(NOT_PRICED[name], { status: 503, reason: "price_missing" });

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
  const tool = toolNamed(name);
  if (!tool) throw new RpcError(-32602, `Unknown tool: ${name}`);
  const grant = await tokenGrant(caller);
  requireScope(caller, grant, tool.needs, requestId);
  if (isWorkspaceTool(name)) return runWorkspaceTool(caller, name, args);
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
      throw invalidInput("calls must be an array of 1 to 50 scene tool calls");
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
      throw invalidInput("document must be an object");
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
      throw invalidInput("application (60) and version (40) must be short names");
    if (result !== "applied" && result !== "partly" && result !== "failed")
      throw invalidInput("result must be applied, partly or failed");
    await checkSceneScope(caller, sceneId);
    await service(() => recordReport(caller.env, { userId: caller.userId, tokenId: caller.token.id, sceneId }, { revision, application, version, result }));
    return { recorded: true };
  }
  if (name === "apply_proposal") {
    const proposalId = str(args, "proposalId");
    const rows = args.rows;
    if (rows !== undefined && (!Array.isArray(rows) || rows.some((r) => !Number.isSafeInteger(r) || r < 0)))
      throw invalidInput("rows must be an array of non-negative integers");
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
  if (name === "generate_scene" || name === "render_still") throw notPriced(name);
  const { sceneId: rawSceneId, ...input } = args;
  const sceneId = str({ sceneId: rawSceneId }, "sceneId");
  await checkSceneScope(caller, sceneId);
  if (name === generateObjectTool.name)
    return runCalls(caller, sceneId, [{ tool: "generate_object", input: parseArgs(generateObjectTool.input, input) as Record<string, unknown> }]);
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
            "Scene tools for Scenographist, the same ones the in-app command rail uses. Lengths are metres, rotations degrees. Read a scene with get_scene; pass its revision as baseRevision to submit_ops for conflict detection. regenerate and generate_object spend credits and are two-step: the first call returns the cost and changes nothing.",
        };
        break;
      }
      case "ping":
        result = {};
        break;
      case "tools/list": {
        // A connection is offered only the tools it may call.
        const grant = await tokenGrant(caller);
        result = { tools: toolList().filter((t) => allows(grant, t.needs)).map(({ needs: _needs, ...listed }) => listed) };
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
    if (e instanceof OAuthScopeRequired) throw e;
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
