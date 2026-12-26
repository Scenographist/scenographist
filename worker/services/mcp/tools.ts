/**
 * What the MCP server offers (#1284): the name, title, hints and schemas of
 * every tool. The scene tools come from shared/scene-tools.ts and are not
 * described a second time. server.ts runs the calls.
 */
import { sceneTools, type SceneTool } from "../../../shared/scene-tools";

type JsonSchema = Record<string, unknown>;

/**
 * Hints an assistant may use to decide when to ask its user. They are advice:
 * every permission is checked by the server whatever the hints say.
 * `destructiveHint` is true for anything that removes or replaces what is
 * there, even though Scenographist can undo it. `openWorldHint` is false
 * everywhere: a tool call reaches the account's own work and nothing else.
 */
export interface ToolHints {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: false;
}
export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  annotations: ToolHints;
}

/** Changes nothing the user would see. */
const READS: ToolHints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Only adds something, and adds it again when called again. */
const ADDS: ToolHints = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** Replaces what is there. Each call saves a take, so a repeat is not free of effect. */
const REPLACES: ToolHints = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
/** Replaces or removes once; the same call again changes nothing more. */
const ONCE: ToolHints = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

const text = { type: "string" };
const nullableText = { type: ["string", "null"] };
const count = { type: "integer", minimum: 0 };
const yesNo = { type: "boolean" };
const list = (items: JsonSchema): JsonSchema => ({ type: "array", items });
const fields = (properties: Record<string, unknown>, required = Object.keys(properties)): JsonSchema => ({
  type: "object",
  properties,
  required,
});

/** A refused call. Clients check results against the tool's schema even when `isError` is set. */
const REFUSED = fields({ error: text, details: {} }, ["error"]);
/** The result shapes of a tool, and the refusal every tool shares. */
const result = (...shapes: JsonSchema[]): JsonSchema => ({ type: "object", anyOf: [...shapes, REFUSED] });

const input = (properties: Record<string, unknown>, required = Object.keys(properties)): JsonSchema => ({
  ...fields(properties, required),
  additionalProperties: false,
});

const sceneIdJson = { type: "string", minLength: 1, maxLength: 200, description: "Scene id" };
const sceneArg = { sceneId: sceneIdJson };
const callJson = input({
  tool: { type: "string", enum: sceneTools.map((t) => t.name) },
  input: { type: "object", description: "The input of that scene tool, as tools/list gives it (without sceneId)" },
});

const vector = fields({ x: { type: "number" }, y: { type: "number" }, z: { type: "number" } });
const objectOut = fields({
  id: text,
  name: text,
  kind: text,
  position: vector,
  size: fields({ width: { type: "number" }, depth: { type: "number" }, height: { type: "number" } }),
  rotation: vector,
  status: text,
  provenance: text,
});
const cost = { anyOf: [{ const: "free" }, fields({ credits: count })] };
const rowOut = fields({
  index: count,
  tool: text,
  objectId: text,
  objectName: text,
  summary: text,
  changes: list(fields({ field: text })),
  cost,
});
const APPLIED = fields({
  applied: { const: true },
  revision: count,
  cost,
  commandId: text,
  takeId: nullableText,
  jobs: list(text),
  rows: list(rowOut),
  objects: list(objectOut),
});
const PROPOSED = fields({
  applied: { const: false },
  proposalId: text,
  revision: count,
  cost: fields({ credits: count }),
  rows: list(rowOut),
  confirm: text,
});
const APPLIED_BEFORE = fields({ applied: { const: true }, proposalId: text, status: { const: "applied" }, commandId: text });

/** A registry tool's MCP input schema: its own JSON Schema plus sceneId. */
export function sceneToolSchema(tool: SceneTool) {
  const schema = tool.jsonSchema as { properties: Record<string, unknown>; required: string[] };
  return {
    ...tool.jsonSchema,
    properties: { sceneId: sceneIdJson, ...schema.properties },
    required: ["sceneId", ...schema.required],
  };
}
/** Adding only adds; proposing changes nothing yet; a second remove finds nothing. */
const sceneToolHints = (tool: SceneTool) =>
  tool.spendsCredits || tool.operation === "add" ? ADDS : tool.operation === "remove" ? ONCE : REPLACES;

export const mcpTools: readonly McpTool[] = [
  {
    name: "list_scenes",
    title: "List scenes",
    description: "List the scenes this token can read, with their revisions. Free.",
    inputSchema: input({}),
    outputSchema: result(
      fields({
        scenes: list(
          fields({ id: text, projectId: text, title: text, discipline: text, revision: count, updatedAt: text }),
        ),
      }),
    ),
    annotations: READS,
  },
  {
    name: "get_scene",
    title: "Read a scene",
    description:
      "Get one scene as JSON: objects with position and size in metres, status, provenance ('exact' or 'visual only') and the scene revision. Free.",
    inputSchema: input(sceneArg),
    outputSchema: result(fields({ id: text, projectId: text, title: text, revision: count, objects: list(objectOut) })),
    annotations: READS,
  },
  {
    name: "get_object",
    title: "Read one object",
    description: "Get one object of a scene. Free.",
    inputSchema: input({ ...sceneArg, objectId: { type: "string", minLength: 1, maxLength: 100 } }),
    outputSchema: result(fields({ revision: count, object: objectOut })),
    annotations: READS,
  },
  {
    name: "changes_since",
    title: "Read changes since a revision",
    description:
      "Batches accepted since a revision, read from the scene log. Returns resync: true when the revision is older than the log; then call get_scene. Free.",
    inputSchema: input({ ...sceneArg, since: count }),
    outputSchema: result(
      fields({
        revision: count,
        resync: yesNo,
        batches: list(fields({ revision: count, source: text, ops: list(fields({ type: text })) })),
      }),
    ),
    annotations: READS,
  },
  {
    name: "submit_ops",
    title: "Edit a scene",
    description:
      "Submit scene tool calls made against baseRevision, applied as one batch. If an object a call touches changed in the scene since then, nothing is applied and a conflict naming the objects is returned. A batch with a regenerate call is priced and proposed, not applied.",
    inputSchema: input({
      ...sceneArg,
      baseRevision: count,
      calls: { type: "array", minItems: 1, maxItems: 50, items: callJson },
    }),
    outputSchema: result(APPLIED, PROPOSED),
    annotations: REPLACES,
  },
  {
    name: "apply_proposal",
    title: "Apply an approved proposal",
    description:
      "Second step of a paid call: apply the rows of a proposal (indexes; all when omitted) and spend its credits. Only a token created with 'allow spending' may apply; for any other token the user approves the proposal in Scenographist and this returns its status.",
    inputSchema: input(
      {
        proposalId: { type: "string", minLength: 1, maxLength: 100 },
        rows: { type: "array", minItems: 1, items: count },
      },
      ["proposalId"],
    ),
    outputSchema: result(APPLIED, APPLIED_BEFORE),
    annotations: ONCE,
  },
];
export const MCP_TOOL_NAMES = mcpTools.map((t) => t.name);

export function toolList(): McpTool[] {
  return [
    ...mcpTools,
    ...(sceneTools as readonly SceneTool[]).map((t) => ({
      name: t.name,
      title: t.title,
      description: `${t.description} ${t.spendsCredits ? "Two-step: the first call returns the cost in credits and changes nothing." : "Free."}`,
      inputSchema: sceneToolSchema(t),
      outputSchema: t.spendsCredits ? result(PROPOSED) : result(APPLIED),
      annotations: sceneToolHints(t),
    })),
  ];
}
