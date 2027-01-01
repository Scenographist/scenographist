/**
 * Scene tools (#11). The scene operations defined once as typed tools: the
 * command rail sends this list to the model and validates replies against it,
 * and the remote MCP server (#21) will expose the same list. Nothing here is
 * specific to the rail's interface.
 *
 * Seven tools wrap an #3 operation from shared/scene.ts; regenerate is
 * the only tool that is not an operation and starts a job through the #9 jobs
 * service. Lengths are metres and rotations degrees, as in the scene document.
 *
 * Workers AI takes JSON Schema; package.json has no zod-to-JSON-Schema
 * converter, so each tool keeps a hand-written JSON Schema beside its zod
 * schema and worker/test/commands.test.ts checks that the two agree.
 */
import { z } from "zod";
import {
  blockoutKinds,
  operationSchema,
  type Scene,
  type SceneObject,
  type SceneOp,
} from "./scene";
import { primitiveDefaults, primitiveGroup } from "./blockout-geometry";
import { UNDRESSED_KINDS, qualitySchema } from "./dress";
import { PLACEABLE, placeComponent, placeInputSchema, type PlaceInput } from "./equipment/place";

type JsonSchema = Record<string, unknown>;

/** The #3 operation's own schema without its type tag: no second shape. */
function opInput<T extends SceneOp["type"]>(type: T) {
  const option = operationSchema.options.find(
    (o) => o.shape.type.value === type,
  );
  if (!option) throw new Error(`No scene operation ${type}`);
  return (option as z.ZodObject<z.ZodRawShape>).omit({ type: true }).strict();
}

const idJson = { type: "string", minLength: 1, maxLength: 100 };
const finite = { type: "number" };
const vectorJson = (description: string): JsonSchema => ({
  type: "object",
  description,
  properties: { x: finite, y: finite, z: finite },
  required: ["x", "y", "z"],
  additionalProperties: false,
});
const sizeJson: JsonSchema = {
  type: "object",
  description: "Box size in metres",
  properties: { width: finite, depth: finite, height: finite },
  required: ["width", "depth", "height"],
  additionalProperties: false,
};
const coordinate = { type: "number", minimum: -10000, maximum: 10000 };
const span = { type: "number", exclusiveMinimum: 0, maximum: 1000 };
const object = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const positiveLength = z.number().finite().positive().max(10000);
const addInput = z
  .object({
    id: z.string().min(1).max(100).optional(),
    kind: z.enum(blockoutKinds),
    name: z.string().min(1).max(200),
    position: z
      .object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() })
      .strict(),
    size: z
      .object({ width: positiveLength, depth: positiveLength, height: positiveLength })
      .strict(),
  })
  .strict();
const regenerateInput = z
  .object({
    id: z.string().min(1).max(100),
    quality: qualitySchema.default("draft"),
    prompt: z.string().min(1).max(2000).optional(),
  })
  .strict();

export interface SceneTool<S extends z.ZodTypeAny = z.ZodTypeAny, N extends string = string> {
  /** Letters, digits, "_" and "-" only (#1284): some assistants refuse any other name. */
  name: N;
  /** Short name people read. */
  title: string;
  description: string;
  input: S;
  /** Hand-written JSON Schema of `input`, for model interfaces. */
  jsonSchema: JsonSchema;
  /** Whether a call can spend credits. */
  spendsCredits: boolean;
  /** The #3 operation type it wraps; null for regenerate. */
  operation: SceneOp["type"] | null;
  /** Build the #3 operation; absent for regenerate. Only placing equipment reads the scene. */
  toOp?: (input: z.infer<S>, newId: () => string, scene: Pick<Scene, "objects" | "bounds">) => SceneOp;
}

/** Typed while declared; stored with its input erased so the list is uniform. */
function tool<S extends z.ZodTypeAny, N extends string>(t: SceneTool<S, N>) {
  return t as unknown as SceneTool<z.ZodTypeAny, N> & { toOp?: (input: any, newId: () => string, scene: Pick<Scene, "objects" | "bounds">) => SceneOp };
}

export const sceneTools = [
  tool({
    name: "move",
    title: "Move object",
    description: "Move an object so its box centre is at position (metres; y is height of the centre).",
    input: opInput("move"),
    jsonSchema: object({ id: idJson, position: vectorJson("New box centre in metres") }, ["id", "position"]),
    spendsCredits: false,
    operation: "move",
    toOp: (i) => ({ type: "move", ...i }) as SceneOp,
  }),
  tool({
    name: "resize",
    title: "Resize object",
    description: "Set an object's box size in metres. The centre stays where it is, so to keep the base in place, also move it by half the change in height.",
    // keepBase is for the server's own rules, so it is not in the schema a model reads.
    input: opInput("resize").extend({ keepBase: z.literal(true).optional() }).strict(),
    jsonSchema: object({ id: idJson, size: sizeJson }, ["id", "size"]),
    spendsCredits: false,
    operation: "resize",
    toOp: ({ keepBase: _, ...i }) => ({ type: "resize", ...i }) as SceneOp,
  }),
  tool({
    name: "rotate",
    title: "Rotate object",
    description: "Set an object's rotation in degrees about x, y (vertical) and z.",
    input: opInput("rotate"),
    jsonSchema: object({ id: idJson, rotation: vectorJson("Rotation in degrees") }, ["id", "rotation"]),
    spendsCredits: false,
    operation: "rotate",
    toOp: (i) => ({ type: "rotate", ...i }) as SceneOp,
  }),
  tool({
    name: "set_material",
    title: "Set material",
    description: "Set the material name of a whole object, or of one part with partId; null clears it.",
    input: opInput("set material"),
    jsonSchema: object(
      {
        id: idJson,
        partId: { type: "string", minLength: 1, maxLength: 100 },
        material: { type: ["string", "null"], maxLength: 2000 },
      },
      ["id", "material"],
    ),
    // Free: the operation starts no job (open question on #11, decided here).
    spendsCredits: false,
    operation: "set material",
    toOp: (i) => ({ type: "set material", ...i }) as SceneOp,
  }),
  tool({
    name: "add",
    title: "Add grey shape",
    description: "Add a grey blockout primitive with a name, box centre and size in metres.",
    input: addInput,
    jsonSchema: object(
      {
        id: idJson,
        kind: { type: "string", enum: [...blockoutKinds] },
        name: { type: "string", minLength: 1, maxLength: 200 },
        position: vectorJson("Box centre in metres"),
        size: sizeJson,
      },
      ["kind", "name", "position", "size"],
    ),
    spendsCredits: false,
    operation: "add",
    toOp: (i, newId) => {
      const { params } = primitiveDefaults(i.kind, i.size.width, i.size.depth);
      return {
        type: "add",
        object: {
          id: i.id ?? newId(),
          parentId: null,
          name: i.name,
          group: primitiveGroup(i.kind),
          role: "",
          kind: i.kind,
          params,
          position: i.position,
          size: i.size,
          rotation: { x: 0, y: 0, z: 0 },
          status: "blockout",
          asset: null,
          material: null,
          notes: null,
          visible: true,
          locked: false,
        },
      };
    },
  }),
  tool({
    name: "place_equipment",
    title: "Place stage equipment",
    description:
      "Add one piece of stage equipment, audience or camera with working defaults. Everything but type is optional. Lights hang on a lighting bar or truss (on), next to the last one unless along is given. A projector goes square to its projection surface (on) at throw distance. A loudspeaker takes a side. Seating, standing areas, loudspeakers and cameras turn to face the object in on. A hoist goes over on; a cable runs from on to to. Give an id to a piece that a later call names in on or to.",
    input: placeInputSchema,
    jsonSchema: object(
      {
        type: { type: "string", enum: [...PLACEABLE], description: "truss is a horizontal truss that carries lights; truss-tower stands" },
        id: idJson,
        name: { type: "string", minLength: 1, maxLength: 200 },
        on: { ...idJson, description: "Id of the object this one belongs to" },
        to: { ...idJson, description: "Id of a cable's other end" },
        side: { type: "string", enum: ["left", "right"], description: "As the audience sees it, for a loudspeaker or masking leg" },
        along: { type: "number", minimum: 0, maximum: 1000, description: "Metres from the left end of the bar, for a light" },
        position: { ...vectorJson("Box centre in metres"), properties: { x: coordinate, y: coordinate, z: coordinate } },
        turn: { type: "number", minimum: -360, maximum: 360, description: "Degrees about the vertical; 0 faces the audience" },
        size: { ...sizeJson, description: "Box size in metres, for a bar, truss, screen or standing area" , properties: { width: span, depth: span, height: span } },
      },
      ["type"],
    ),
    spendsCredits: false,
    operation: "add",
    toOp: (i: PlaceInput, newId, scene) => ({ type: "add", object: placeComponent(scene, i, i.id ?? newId()) }),
  }),
  tool({
    name: "remove",
    title: "Remove object",
    description: "Remove an object from the scene.",
    input: opInput("remove"),
    jsonSchema: object({ id: idJson }, ["id"]),
    spendsCredits: false,
    operation: "remove",
    toOp: (i) => ({ type: "remove", ...i }) as SceneOp,
  }),
  tool({
    name: "regenerate",
    title: "Propose a new model for an object",
    description: "Generate a new model for an object in place (draft or final quality). Spends credits.",
    input: regenerateInput,
    jsonSchema: object(
      {
        id: idJson,
        quality: { type: "string", enum: ["draft", "final"] },
        prompt: { type: "string", minLength: 1, maxLength: 2000 },
      },
      ["id"],
    ),
    spendsCredits: true,
    operation: null,
  }),
] as const;

export type SceneToolName = (typeof sceneTools)[number]["name"];
export const sceneToolNames = sceneTools.map((t) => t.name) as [SceneToolName, ...SceneToolName[]];
/**
 * Names with a space, used before #1284. Tools that were set up earlier and proposals that
 * were stored earlier still send them, so they keep working. They are not listed.
 */
export const TOOL_ALIASES: Readonly<Record<string, SceneToolName>> = { "set material": "set_material", "place equipment": "place_equipment" };
const currentName = (name: unknown) =>
  typeof name === "string" && Object.hasOwn(TOOL_ALIASES, name) ? TOOL_ALIASES[name] : name;
export function findTool(name: string): SceneTool | undefined {
  return (sceneTools as readonly SceneTool[]).find((t) => t.name === currentName(name));
}

const generatedKinds = blockoutKinds.filter((kind) => !UNDRESSED_KINDS.has(kind));
/**
 * Scene tools only a connector may call (#1288). They are kept out of
 * `sceneTools`, so the command rail and its model are never offered them.
 */
export const generateObjectTool = tool({
  name: "generate_object",
  title: "Propose a new object",
  description:
    "Propose a new object: a grey shape of the given kind, box centre and size in metres, and a generated model for it from the prompt. Spends credits, so it only makes a proposal.",
  input: addInput
    .extend({ prompt: z.string().min(1).max(2000), quality: qualitySchema.default("draft") })
    .refine((i) => !UNDRESSED_KINDS.has(i.kind), { path: ["kind"], message: "This kind has no generated model" }),
  jsonSchema: object(
    {
      kind: { type: "string", enum: generatedKinds },
      name: { type: "string", minLength: 1, maxLength: 200 },
      position: vectorJson("Box centre in metres"),
      size: sizeJson,
      prompt: { type: "string", minLength: 1, maxLength: 2000 },
      quality: { type: "string", enum: ["draft", "final"] },
    },
    ["kind", "name", "position", "size", "prompt"],
  ),
  spendsCredits: true,
  operation: "add",
  toOp: ({ prompt: _prompt, quality: _quality, ...shape }, newId, scene) => sceneTools.find((t) => t.name === "add")!.toOp!(shape, newId, scene),
});

/** A tool call as the model, the rail and the MCP server send it. */
export const toolCallSchema = z
  .object({ tool: z.preprocess(currentName, z.enum(sceneToolNames)), input: z.record(z.string(), z.unknown()) })
  .strict();
export type ToolCall = z.infer<typeof toolCallSchema>;
/** A stored connector proposal also holds the connector's own tools. */
export type ConnectorCall = ToolCall | { tool: "generate_object"; input: Record<string, unknown> };

/** Parse a call against its tool's schema; null when it fails. `connector` also accepts the connector's own tools. */
export function parseToolCall(raw: unknown, connector = false): { tool: SceneTool; input: Record<string, unknown> } | null {
  const own = connector && (raw as ConnectorCall | null)?.tool === generateObjectTool.name;
  const call = own ? null : toolCallSchema.safeParse(raw);
  if (call && !call.success) return null;
  const tool: SceneTool = call ? findTool(call.data.tool)! : generateObjectTool;
  const input = tool.input.safeParse(call ? call.data.input : (raw as ConnectorCall).input);
  if (!input.success) return null;
  const record = z.record(z.string(), z.unknown()).safeParse(input.data);
  return record.success ? { tool, input: record.data } : null;
}

/** The object a call acts on; add calls name a new id. */
export function callTarget(input: Record<string, unknown>) {
  return typeof input.id === "string" ? input.id : null;
}

/** Every object a call depends on: the one it changes, and the ones it places something on or connects. */
export const callRefs = (input: Record<string, unknown>) =>
  [input.id, input.on, input.to].filter((v): v is string => typeof v === "string");

/** Compact listing sent to the model: no assets, notes or params. */
export function sceneListing(objects: SceneObject[]) {
  return objects.map((o) => ({
    id: o.id,
    name: o.name,
    kind: o.kind,
    role: o.role,
    position: o.position,
    size: o.size,
    rotation: o.rotation,
    material: o.material,
    status: o.status,
    locked: o.locked,
  }));
}
