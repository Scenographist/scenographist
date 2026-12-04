/**
 * Stateless MCP (Streamable HTTP, JSON responses) over the scene operations.
 *
 * Every write goes through writeScene → the scene's Durable Object, the one
 * validated write path (#3). No operation is reimplemented here and no applied
 * operation is stored here: the scene_operations log is the only copy.
 */
import type { Env, Variables } from "../../env";
import {
  operationSchema,
  type Scene,
  type SceneLog,
  type SceneOp,
} from "../../../shared/scene";
import {
  operationJsonSchema,
  sceneToolByName,
  sceneToolInputSchema,
  sceneTools,
  toolCallToOps,
} from "../../../shared/scene-tools";
import { sceneRequest, writeScene } from "../scene";
import { ApiError } from "../../lib/errors";
import { id as prefixedId, now } from "../../lib/ids";

export const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26"];
export const SERVER_INFO = { name: "scenographist", version: "0.1.0" };

interface Caller {
  env: Env;
  userId: string;
  token: NonNullable<Variables["apiToken"]>;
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

/** A tool-level failure: returned as a result with isError, per the MCP spec. */
class ToolError extends Error {
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

const sceneArg = { sceneId: { type: "string", description: "Scene id" } };
const readTools = [
  {
    name: "list_scenes",
    description: "List the scenes this token can read, with their revisions.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_scene",
    description:
      "Get one scene as JSON: objects with position and size in metres, status, provenance ('exact' or 'visual only') and the scene revision.",
    inputSchema: {
      type: "object",
      properties: sceneArg,
      required: ["sceneId"],
      additionalProperties: false,
    },
  },
  {
    name: "get_object",
    description: "Get one object of a scene.",
    inputSchema: {
      type: "object",
      properties: { ...sceneArg, objectId: { type: "string" } },
      required: ["sceneId", "objectId"],
      additionalProperties: false,
    },
  },
  {
    name: "changes_since",
    description:
      "Batches accepted since a revision, read from the scene log. Returns resync: true when the revision is older than the log; then call get_scene.",
    inputSchema: {
      type: "object",
      properties: { ...sceneArg, since: { type: "integer", minimum: 0 } },
      required: ["sceneId", "since"],
      additionalProperties: false,
    },
  },
  {
    name: "submit_ops",
    description:
      "Submit operations made against baseRevision. If any touched object changed in the scene since then, nothing is applied and a conflict naming the objects is returned.",
    inputSchema: {
      type: "object",
      properties: {
        ...sceneArg,
        baseRevision: { type: "integer", minimum: 0 },
        ops: { type: "array", minItems: 1, items: operationJsonSchema },
      },
      required: ["sceneId", "baseRevision", "ops"],
      additionalProperties: false,
    },
  },
];

export function toolList() {
  return [
    ...readTools,
    ...sceneTools.map((t) => ({
      name: t.name,
      description: `${t.description} Free.`,
      inputSchema: sceneToolInputSchema(t),
    })),
  ];
}

async function doJson(response: Response) {
  const body = (await response.json().catch(() => null)) as
    | { error?: string; details?: unknown }
    | null;
  if (!response.ok)
    throw new ToolError(body?.error ?? `Scene request failed (${response.status})`, {
      status: response.status,
      ...(body?.details !== undefined ? { violations: body.details } : {}),
    });
  return body;
}

function str(args: Record<string, unknown>, key: string) {
  const value = args[key];
  if (typeof value !== "string" || !value)
    throw new RpcError(-32602, `${key} must be a non-empty string`);
  return value;
}
function int(args: Record<string, unknown>, key: string) {
  const value = args[key];
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new RpcError(-32602, `${key} must be a non-negative integer`);
  return value as number;
}

/** Scene ids a token may reach; a scene-limited token reaches only its scene. */
function checkSceneScope(caller: Caller, sceneId: string) {
  if (caller.token.sceneId && caller.token.sceneId !== sceneId)
    throw new ToolError("Scene not found", { status: 404 });
}

async function readScene(caller: Caller, sceneId: string): Promise<Scene> {
  checkSceneScope(caller, sceneId);
  try {
    return (await doJson(
      await sceneRequest(caller.env, caller.userId, sceneId, "/snapshot"),
    )) as Scene;
  } catch (e) {
    if (e instanceof ApiError) throw new ToolError(e.message, { status: e.status });
    throw e;
  }
}

async function readLog(
  caller: Caller,
  sceneId: string,
  since: number,
  objectId?: string,
): Promise<SceneLog[]> {
  const query = new URLSearchParams({ since: String(since) });
  if (objectId) query.set("objectId", objectId);
  return (await doJson(
    await sceneRequest(caller.env, caller.userId, sceneId, `/log?${query}`),
  )) as SceneLog[];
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
    .bind(
      prefixedId("link"),
      caller.userId,
      sceneId,
      caller.token.id,
      caller.token.clientKind,
      now(),
      revision,
    )
    .run();
}

async function setConflicts(
  caller: Caller,
  sceneId: string,
  conflicts: { objectId: string; objectName: string }[],
) {
  await caller.env.DB.prepare(
    "UPDATE scene_links SET conflicts = ? WHERE token_id = ? AND scene_id = ?",
  )
    .bind(JSON.stringify(conflicts), caller.token.id, sceneId)
    .run();
}

function opObjectId(op: SceneOp) {
  return op.type === "add" ? op.object.id : "id" in op ? op.id : null;
}

async function applyBatch(
  caller: Caller,
  sceneId: string,
  baseRevision: number,
  ops: SceneOp[],
) {
  checkSceneScope(caller, sceneId);
  let scene: Scene;
  try {
    const response = await writeScene(
      caller.env,
      caller.userId,
      sceneId,
      { baseRevision, ops },
      "mcp",
      "drawn",
    );
    scene = (await doJson(response)) as Scene;
  } catch (e) {
    if (e instanceof ApiError) throw new ToolError(e.message, { status: e.status });
    throw e;
  }
  await touchLink(caller, sceneId, scene.revision);
  return {
    revision: scene.revision,
    cost: "free",
    applied: ops.map((op) => ({ type: op.type, id: opObjectId(op), cost: "free" })),
    objects: scene.objects.filter((o) => ops.some((op) => opObjectId(op) === o.id)),
  };
}

async function callTool(
  caller: Caller,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (name === "list_scenes") {
    const { results } = await caller.env.DB.prepare(
      `SELECT id, project_id, title, discipline, revision, updated_at FROM scenes
        WHERE user_id = ? ${caller.token.sceneId ? "AND id = ?" : ""}
        ORDER BY updated_at DESC`,
    )
      .bind(...[caller.userId, ...(caller.token.sceneId ? [caller.token.sceneId] : [])])
      .all<Record<string, unknown>>();
    return {
      scenes: results.map((r) => ({
        id: r.id,
        projectId: r.project_id,
        title: r.title,
        discipline: r.discipline,
        revision: r.revision,
        updatedAt: r.updated_at,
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
    const since = int(args, "since");
    const scene = await readScene(caller, sceneId);
    const batches = await readLog(caller, sceneId, since);
    // The log is capped; a gap between `since` and its oldest entry means the
    // tool cannot replay to the current revision and must re-read the scene.
    const resync =
      since < scene.revision &&
      (batches.length === 0 || batches[0].revision !== since + 1);
    await touchLink(caller, sceneId, scene.revision);
    return { revision: scene.revision, resync, batches: resync ? [] : batches };
  }
  if (name === "submit_ops") {
    const sceneId = str(args, "sceneId");
    const baseRevision = int(args, "baseRevision");
    if (!Array.isArray(args.ops) || !args.ops.length)
      throw new RpcError(-32602, "ops must be a non-empty array");
    const parsed = args.ops.map((op) => operationSchema.safeParse(op));
    const bad = parsed.findIndex((p) => !p.success);
    if (bad >= 0)
      throw new ToolError(`Invalid operation at index ${bad}`, {
        status: 400,
        issues: parsed[bad].error?.issues,
      });
    const ops = parsed.map((p) => p.data!) as SceneOp[];
    const scene = await readScene(caller, sceneId);
    if (baseRevision > scene.revision)
      throw new ToolError("baseRevision is ahead of the scene", { status: 409 });
    const touched = [...new Set(ops.map(opObjectId).filter((v): v is string => !!v))];
    const conflicts: { objectId: string; objectName: string }[] = [];
    if (baseRevision < scene.revision) {
      for (const objectId of touched) {
        const changes = await readLog(caller, sceneId, baseRevision, objectId);
        if (changes.length)
          conflicts.push({
            objectId,
            objectName: scene.objects.find((o) => o.id === objectId)?.name ?? objectId,
          });
      }
    }
    if (conflicts.length) {
      await touchLink(caller, sceneId, baseRevision);
      await setConflicts(caller, sceneId, conflicts);
      throw new ToolError(
        `Conflict: ${conflicts.map((c) => c.objectName).join(", ")} changed in the scene since revision ${baseRevision}. Nothing was applied.`,
        { status: 409, conflict: conflicts },
      );
    }
    // Untouched objects may have changed; the batch rebases onto the current
    // revision and is validated as a whole by the Durable Object.
    const result = await applyBatch(caller, sceneId, scene.revision, ops);
    await setConflicts(caller, sceneId, []);
    return result;
  }
  const tool = sceneToolByName.get(name);
  if (!tool) throw new RpcError(-32602, `Unknown tool: ${name}`);
  const sceneId = str(args, "sceneId");
  const baseRevision = int(args, "baseRevision");
  let ops: SceneOp[];
  try {
    ops = toolCallToOps(tool, args);
  } catch (e) {
    throw new ToolError("Invalid arguments", {
      status: 400,
      issues: (e as { issues?: unknown }).issues,
    });
  }
  return applyBatch(caller, sceneId, baseRevision, ops);
}

function toolResult(value: unknown, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value,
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
            "Scene operations for Scenographist. Lengths are metres. Read a scene's revision with get_scene and pass it as baseRevision on edits.",
        };
        break;
      }
      case "ping":
        result = {};
        break;
      case "tools/list":
        result = { tools: toolList() };
        break;
      case "tools/call": {
        const name = params.name;
        if (typeof name !== "string")
          throw new RpcError(-32602, "name must be a string");
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        if (typeof args !== "object" || Array.isArray(args))
          throw new RpcError(-32602, "arguments must be an object");
        try {
          result = toolResult(await callTool(caller, name, args));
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
