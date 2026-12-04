/**
 * Scene operations as tools, defined once.
 *
 * The command rail (#11) and the remote MCP server (#21) both use these
 * definitions: the same names, descriptions and JSON input schemas, and the
 * same mapping from a tool call to `SceneOp`s from shared/scene.ts. No tool
 * input carries provenance; the server derives it (#3).
 */
import { operationSchema, type SceneOp } from "./scene";

type JsonSchema = Record<string, unknown>;

const num = { type: "number" };
const vector: JsonSchema = {
  type: "object",
  properties: { x: num, y: num, z: num },
  required: ["x", "y", "z"],
  additionalProperties: false,
};
const size: JsonSchema = {
  type: "object",
  description: "Metres",
  properties: { width: num, depth: num, height: num },
  required: ["width", "depth", "height"],
  additionalProperties: false,
};
const nullableString = (description: string, maxLength = 2000): JsonSchema => ({
  type: ["string", "null"],
  maxLength,
  description,
});
const status = { type: "string", enum: ["blockout", "draft", "final"] };
const group = {
  type: "string",
  enum: ["set", "props", "people", "lights", "cameras", "world"],
};

const objectInput: JsonSchema = {
  type: "object",
  description:
    "A scene object. Lengths in metres, rotation in degrees, Y up, position is the box centre.",
  properties: {
    id: { type: "string", minLength: 1, maxLength: 100 },
    parentId: nullableString("Parent object id", 100),
    name: { type: "string", minLength: 1, maxLength: 200 },
    group,
    role: { type: "string", maxLength: 2000 },
    kind: { type: "string", maxLength: 100, description: "Registered kind, e.g. box" },
    params: { type: "object" },
    position: vector,
    size,
    rotation: vector,
    status,
    asset: nullableString("R2 key under the owner's prefix", 1024),
    material: nullableString("Material"),
    notes: nullableString("Notes"),
    visible: { type: "boolean" },
    locked: { type: "boolean" },
  },
  required: [
    "id",
    "parentId",
    "name",
    "group",
    "role",
    "kind",
    "params",
    "position",
    "size",
    "rotation",
    "status",
    "asset",
    "material",
    "notes",
    "visible",
    "locked",
  ],
  additionalProperties: false,
};

export interface SceneTool {
  name: string;
  description: string;
  /** The SceneOp type this tool produces. */
  op: SceneOp["type"];
  /** JSON Schema for the operation fields (without sceneId/baseRevision). */
  fields: Record<string, JsonSchema>;
  required: string[];
}

const objectId = { type: "string", minLength: 1, maxLength: 100, description: "Object id" };
const one = (
  name: string,
  op: SceneOp["type"],
  description: string,
  field?: [string, JsonSchema],
): SceneTool => ({
  name,
  op,
  description,
  fields: { id: objectId, ...(field ? { [field[0]]: field[1] } : {}) },
  required: ["id", ...(field ? [field[0]] : [])],
});

export const sceneTools: SceneTool[] = [
  {
    name: "add_object",
    op: "add",
    description: "Add one object to the scene.",
    fields: { object: objectInput },
    required: ["object"],
  },
  one("remove_object", "remove", "Remove one object."),
  one("move_object", "move", "Move an object; position is its centre in metres.", [
    "position",
    vector,
  ]),
  one("resize_object", "resize", "Resize an object, in metres.", ["size", size]),
  one("rotate_object", "rotate", "Rotate an object, degrees about X, Y, Z.", [
    "rotation",
    vector,
  ]),
  one("rename_object", "rename", "Rename an object.", [
    "name",
    { type: "string", minLength: 1, maxLength: 200 },
  ]),
  one("reparent_object", "reparent", "Change an object's parent.", [
    "parentId",
    nullableString("Parent object id or null", 100),
  ]),
  one("set_object_params", "set params", "Replace an object's kind params.", [
    "params",
    { type: "object" },
  ]),
  one("set_object_status", "set status", "Set blockout, draft or final.", [
    "status",
    status,
  ]),
  one("set_object_role", "set role", "Set the object's role text.", [
    "role",
    { type: "string", maxLength: 2000 },
  ]),
  one("set_object_material", "set material", "Set or clear the material.", [
    "material",
    nullableString("Material"),
  ]),
  one("set_object_notes", "set notes", "Set or clear notes.", [
    "notes",
    nullableString("Notes"),
  ]),
  one("set_object_visible", "set visible", "Show or hide an object.", [
    "visible",
    { type: "boolean" },
  ]),
  one("set_object_locked", "set locked", "Lock or unlock an object.", [
    "locked",
    { type: "boolean" },
  ]),
];

export const sceneToolByName = new Map(sceneTools.map((t) => [t.name, t]));

/** Full JSON input schema for a scene tool, including scene and base revision. */
export function sceneToolInputSchema(tool: SceneTool): JsonSchema {
  return {
    type: "object",
    properties: {
      sceneId: { type: "string", description: "Scene id" },
      baseRevision: {
        type: "integer",
        minimum: 0,
        description: "The scene revision this edit was made against",
      },
      ...tool.fields,
    },
    required: ["sceneId", "baseRevision", ...tool.required],
    additionalProperties: false,
  };
}

/** The JSON Schema of one operation inside a multi-operation batch. */
export const operationJsonSchema: JsonSchema = {
  type: "object",
  description:
    "One scene operation: { type, ...fields } where type is one of the scene tool operations.",
  properties: {
    type: { type: "string", enum: sceneTools.map((t) => t.op) },
  },
  required: ["type"],
};

/**
 * Map a tool call's arguments to scene operations. Throws a ZodError when the
 * arguments do not match the operation (unknown fields included).
 */
export function toolCallToOps(
  tool: SceneTool,
  args: Record<string, unknown>,
): SceneOp[] {
  const { sceneId: _s, baseRevision: _b, ...fields } = args;
  return [operationSchema.parse({ type: tool.op, ...fields })];
}
