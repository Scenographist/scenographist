/**
 * What the MCP server offers (#1284): the name, title, hints and schemas of
 * every tool. The scene tools come from shared/scene-tools.ts and are not
 * described a second time. server.ts runs the calls.
 */
import { z } from "zod";
import { findTool, generateObjectTool, sceneTools, type SceneTool } from "../../../shared/scene-tools";
import type { Needs } from "./access";
import { workspaceInputs, type WorkspaceTool } from "./workspaceTools";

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
  /** What the connection must be allowed to do. Not sent to clients. */
  needs: Needs;
}

/** Changes nothing the user would see. */
const READS: ToolHints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Only adds something, and adds it again when called again. */
const ADDS: ToolHints = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** Adds something once; the same call again changes nothing more. */
const ADDS_ONCE: ToolHints = { ...ADDS, idempotentHint: true };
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

const registryTool = (t: SceneTool, needs: Needs): McpTool => ({
  name: t.name,
  needs,
  title: t.title,
  description: `${t.description} ${t.spendsCredits ? "Two-step: the first call returns the cost in credits and changes nothing." : "Free."}`,
  inputSchema: sceneToolSchema(t),
  outputSchema: t.spendsCredits ? result(PROPOSED) : result(APPLIED),
  annotations: sceneToolHints(t),
});

/** The listed schema is the one the call is checked against. */
const inputOf = (name: WorkspaceTool): JsonSchema => {
  const { $schema: _s, ...schema } = z.toJSONSchema(workspaceInputs[name], { io: "input" }) as JsonSchema;
  return schema;
};
const publicationOut = {
  takeId: text,
  sceneId: text,
  takeNumber: count,
  takeName: text,
  sceneRevision: count,
  publicationId: text,
  digest: text,
  publishedAt: text,
};
const projectOut = { id: text, title: text, category: text, status: text };

/** Projects, takes, exports and jobs (#1287); run by workspaceTools.ts. */
const workspaceTools: readonly (McpTool & { name: WorkspaceTool })[] = [
  {
    name: "list_projects",
    needs: "read",
    title: "List projects",
    description: "List the projects this connection can read. Free.",
    inputSchema: inputOf("list_projects"),
    outputSchema: result(fields({ projects: list(fields({ ...projectOut, sceneCount: count, updatedAt: text })) })),
    annotations: READS,
  },
  {
    name: "create_project",
    needs: "projects:write",
    title: "Start a project",
    description: "Start an empty project. Free. Use create_scene to add a scene to it.",
    inputSchema: inputOf("create_project"),
    outputSchema: result(fields(projectOut)),
    annotations: ADDS,
  },
  {
    name: "create_scene",
    needs: "projects:write",
    title: "Start a scene",
    description: "Start an empty scene in a project, with sizes in metres. Free. Use add and submit_ops to fill it.",
    inputSchema: inputOf("create_scene"),
    outputSchema: result(
      fields({
        id: text,
        projectId: text,
        title: text,
        discipline: text,
        bounds: fields({ width: { type: "number" }, depth: { type: "number" }, height: { type: "number" } }),
        revision: count,
      }),
    ),
    annotations: ADDS,
  },
  {
    name: "list_takes",
    needs: "read",
    title: "List takes",
    description: "List the saved takes of a scene, oldest first, with which one is current and which is approved. Free.",
    inputSchema: inputOf("list_takes"),
    outputSchema: result(
      fields({
        takes: list(
          fields({ id: text, number: count, name: text, summary: text, sceneRevision: count, createdAt: text, current: yesNo, approved: yesNo }),
        ),
      }),
    ),
    annotations: READS,
  },
  {
    name: "plan_export",
    needs: "export",
    title: "Preview an export",
    description:
      "List the files an export would hold, and its warnings, without making it. Kinds: previs, stage, engine, bim. Set options.takeId to export a saved take. Free.",
    inputSchema: inputOf("plan_export"),
    outputSchema: result(
      fields({ kind: text, files: list(fields({ path: text, fidelity: text })), warnings: list(text), complete: yesNo }),
    ),
    annotations: READS,
  },
  {
    name: "create_export",
    needs: "export",
    title: "Make an export package",
    description:
      "Start an export package and return its id at once. The files are written afterwards: ask get_export for progress and the download link. Free.",
    inputSchema: inputOf("create_export"),
    outputSchema: result(fields({ packageId: text, status: text, next: text })),
    annotations: ADDS,
  },
  {
    name: "get_export",
    needs: "export",
    title: "Check an export package",
    description:
      "Read the state of an export package. When it is finished, download.url is a link to this package only, as a ZIP. It works for ten minutes; call again for a new one. Free.",
    inputSchema: inputOf("get_export"),
    outputSchema: result(
      fields({
        packageId: text,
        sceneId: text,
        kind: text,
        status: text,
        error: nullableText,
        sceneRevision: { type: ["integer", "null"] },
        progress: fields({ done: count, total: count }),
        files: list(
          fields({ path: text, sizeBytes: { type: ["integer", "null"] }, fidelity: text, status: text, error: nullableText }),
        ),
        download: { anyOf: [{ type: "null" }, fields({ url: text, expiresAt: text })] },
      }),
    ),
    annotations: READS,
  },
  {
    name: "get_job",
    needs: "read",
    title: "Check a job",
    description: "Read the state of a generation job: its status, progress in per cent and any error. Free.",
    inputSchema: inputOf("get_job"),
    outputSchema: result(
      fields({
        jobId: text,
        kind: text,
        status: text,
        progress: { type: "number" },
        sceneId: nullableText,
        objectId: nullableText,
        costCredits: { type: ["integer", "null"] },
        error: nullableText,
        createdAt: text,
        finishedAt: nullableText,
      }),
    ),
    annotations: READS,
  },
  {
    name: "list_publications",
    needs: "export",
    title: "List published takes",
    description: "List the takes that were published, newest first, up to 200. Free. Publishing itself is done in the app.",
    inputSchema: inputOf("list_publications"),
    outputSchema: result(fields({ publications: list(fields(publicationOut)) })),
    annotations: READS,
  },
  {
    name: "get_publication",
    needs: "export",
    title: "Read a published take",
    description:
      "Read a published take: its manifest, its digest and a link that downloads this publication only. The link works for ten minutes. The digest is the SHA-256 of the manifest as canonical JSON. Free.",
    inputSchema: inputOf("get_publication"),
    outputSchema: result(fields({ ...publicationOut, manifest: { type: "object" }, download: fields({ url: text, expiresAt: text }) })),
    annotations: READS,
  },
  {
    name: "acknowledge_publication",
    needs: "export",
    title: "Confirm an import",
    description:
      "Tell the account that this published take was imported. Call it only after the import worked. Send the digest you worked out from the downloaded manifest: a wrong one is refused and nothing is recorded. Free.",
    inputSchema: inputOf("acknowledge_publication"),
    outputSchema: result(
      fields({ status: text, receiptId: text, publicationId: text, digest: text, at: text, target: { type: "null" }, note: text }),
    ),
    annotations: ADDS_ONCE,
  },
];

export const mcpTools: readonly McpTool[] = [
  {
    name: "list_scenes",
    needs: "read",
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
    needs: "read",
    title: "Read a scene",
    description:
      "Get one scene as JSON: objects with position and size in metres, status, provenance ('exact' or 'visual only') and the scene revision. Free.",
    inputSchema: input(sceneArg),
    outputSchema: result(fields({ id: text, projectId: text, title: text, revision: count, objects: list(objectOut) })),
    annotations: READS,
  },
  {
    name: "get_object",
    needs: "read",
    title: "Read one object",
    description: "Get one object of a scene. Free.",
    inputSchema: input({ ...sceneArg, objectId: { type: "string", minLength: 1, maxLength: 100 } }),
    outputSchema: result(fields({ revision: count, object: objectOut })),
    annotations: READS,
  },
  {
    name: "changes_since",
    needs: "read",
    title: "Read changes since a revision",
    description:
      "Batches accepted since a revision, read from the scene log. Without `since`, everything this token has not read yet. Returns resync: true when the revision is older than the log; then call get_scene. Free.",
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
    needs: "write",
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
    name: "return_changes",
    needs: "write",
    title: "Return changes",
    description:
      "Return edits made in your application to a published take, as a scenographist.external-return/1 document (sentDigest is the publication's digest). Nothing in the scene changes: the owner compares and accepts or rejects them in Scenographist. Sending the same changes again stores nothing new and returns their status. Leaving an object out never deletes it. Free.",
    inputSchema: input({ ...sceneArg, document: { type: "object", description: "scenographist.external-return/1" } }),
    outputSchema: result(fields({ id: text, status: text, repeated: yesNo, applied: { const: false } })),
    annotations: ADDS_ONCE,
  },
  {
    name: "report_changes",
    needs: "write",
    title: "Report what was done",
    description:
      "Report what your application did with a scene revision this token has read. Shown to the owner as the application's own report. Changes nothing in the scene. Free.",
    inputSchema: input({
      ...sceneArg,
      revision: count,
      application: { type: "string", minLength: 1, maxLength: 60 },
      version: { type: "string", minLength: 1, maxLength: 40 },
      result: { type: "string", enum: ["applied", "partly", "failed"] },
    }),
    outputSchema: result(fields({ recorded: { const: true } })),
    annotations: ONCE,
  },
  {
    name: "apply_proposal",
    needs: "write",
    title: "Apply an approved proposal",
    description:
      "Second step of a paid call: apply the rows of a proposal (indexes; all when omitted) and spend its credits. Only a token created with 'allow spending' may apply; for any other token the user approves the proposal in Scenographist and this returns its status. If the price changed, nothing starts: make the call again for a new proposal. Rows that did not start are listed in notStarted and wait in the proposal restProposalId.",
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
  registryTool(generateObjectTool, "generate"),
  {
    name: "generate_scene",
    needs: "generate",
    title: "Propose a new scene",
    description: "Not available yet: making a whole scene from a prompt has no price. Always refused, and nothing is spent.",
    inputSchema: {
      type: "object",
      properties: { projectId: text, prompt: { type: "string", minLength: 1, maxLength: 2000 } },
      required: ["projectId", "prompt"],
      additionalProperties: false,
    },
    outputSchema: result(PROPOSED),
    annotations: ADDS,
  },
  {
    name: "render_still",
    needs: "render",
    title: "Propose a still",
    description: "Not available yet: rendering a still has no price. Always refused, and nothing is spent.",
    inputSchema: { type: "object", properties: { sceneId: text }, required: ["sceneId"], additionalProperties: false },
    outputSchema: result(PROPOSED),
    annotations: ADDS,
  },
  ...workspaceTools,
];
export const MCP_TOOL_NAMES = mcpTools.map((t) => t.name);

const byName = new Map<string, McpTool>();
/** The listed tool a name means, old names included. */
export function toolNamed(name: string): McpTool | undefined {
  if (!byName.size) for (const tool of toolList()) byName.set(tool.name, tool);
  return byName.get(findTool(name)?.name ?? name);
}

export function toolList(): McpTool[] {
  return [
    ...mcpTools,
    ...(sceneTools as readonly SceneTool[]).map((t) => registryTool(t, "write")),
  ];
}
