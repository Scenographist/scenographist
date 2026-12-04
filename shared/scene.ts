import { z } from "zod";

// D1 rows are capped at 2,000,000 bytes; SQLite DO values at 8 MB.
// Leave room for D1 metadata/columns and bound validation's quadratic work.
export const MAX_SCENE_BYTES = 1_000_000;
export const MAX_SCENE_OBJECTS = 500;
export const MAX_SCENE_LOG = 100;
export const MAX_SCENE_LOG_BYTES = 1_000_000;
export const disciplineSchema = z.enum([
  "stage",
  "film",
  "game",
  "architecture",
  "interior",
]);
export type Discipline = z.infer<typeof disciplineSchema>;
const number = z.number().finite();
export const vectorSchema = z
  .object({ x: number, y: number, z: number })
  .strict();
export const sizeSchema = z
  .object({ width: number, depth: number, height: number })
  .strict();
export const boundsSchema = sizeSchema.refine(
  (s) => Object.values(s).every((v) => v > 0 && v <= 10000),
  "Bounds must be positive metres, at most 10000",
);
export const statusSchema = z.enum(["blockout", "draft", "final"]);
export const groupSchema = z.enum([
  "set",
  "props",
  "people",
  "lights",
  "cameras",
  "world",
]);
export const kindRegistry = new Map<
  string,
  { params: z.ZodTypeAny; overlap: boolean; bounds: boolean }
>();
export function registerKind(
  name: string,
  definition: { params: z.ZodTypeAny; overlap: boolean; bounds: boolean },
) {
  if (kindRegistry.has(name))
    throw new Error(`Kind already registered: ${name}`);
  kindRegistry.set(name, definition);
}
registerKind("box", {
  params: z.object({}).strict(),
  overlap: true,
  bounds: true,
});
export const settingRegistry = new Map<string, z.ZodTypeAny>();
export function registerSceneSetting(key: string, schema: z.ZodTypeAny) {
  if (settingRegistry.has(key))
    throw new Error(`Setting already registered: ${key}`);
  settingRegistry.set(key, schema);
}

// ---------------------------------------------------------------------------
// Kinds and settings added by #23 (parts and materials) and #24 (build sheet).
// They live here, not in side-effect modules, so the Worker, the Durable
// Object and the client always share one registry (see docs/scene-foundation.md).
// ---------------------------------------------------------------------------
const metres = z.number().finite().positive().max(10000);

/**
 * Blockout kinds `platform` and `stair` belong to #7. Until #7 lands they are
 * registered here with permissive params so build-sheet templates (#24) have
 * something to read; #7 replaces these definitions with its own schemas.
 */
registerKind("platform", {
  params: z.object({}).passthrough(),
  overlap: true,
  bounds: true,
});
registerKind("stair", {
  params: z
    .object({ steps: z.number().int().min(1).max(100).optional() })
    .passthrough(),
  overlap: true,
  bounds: true,
});

/** #24: a stepped platform entered by the designer; overall size is object.size. */
export const steppedPlatformParamsSchema = z
  .object({
    steps: z.number().int().min(1).max(50),
    treadDepth: metres,
    riserHeight: metres,
    thickness: z.number().finite().positive().max(0.2),
  })
  .strict();
registerKind("stepped_platform", {
  params: steppedPlatformParamsSchema,
  overlap: true,
  bounds: true,
});

/**
 * #23: a visual split of a generated object. SceneObject.parentId is the
 * object it belongs to. Parts take no part in bounds or overlap checks.
 */
export const partParamsSchema = z
  .object({
    name: z.string().min(1).max(200),
    /** Mesh index in the parent's GLB, or an R2 key of a split mesh. */
    meshRef: z.union([z.number().int().nonnegative(), z.string().max(1024)]).nullable(),
    source: z.enum(["manual", "automatic"]),
    confidence: z.number().min(0).max(1).nullable(),
    hidden: z.boolean(),
    materialId: z.string().max(100).nullable(),
  })
  .strict();
registerKind("part", { params: partParamsSchema, overlap: false, bounds: false });

/** #23: the scene material palette, written only through `set scene setting`. */
export const materialSchema = z
  .object({
    id: z.string().min(1).max(100),
    name: z.string().min(1).max(200),
    color: z.string().regex(/^#[0-9a-f]{6}$/i),
    roughness: z.number().min(0).max(1),
    metalness: z.number().min(0).max(1),
  })
  .strict();
export type SceneMaterial = z.infer<typeof materialSchema>;
export const PARTS_MATERIALS_KEY = "parts-materials";
export const partsMaterialsSchema = z
  .object({
    materials: z.array(materialSchema).max(500),
    locked: z.boolean(),
  })
  .strict();
export type PartsMaterials = z.infer<typeof partsMaterialsSchema>;
registerSceneSetting(PARTS_MATERIALS_KEY, partsMaterialsSchema);
const text = z.string().max(2000);
const objectFields = {
  id: z.string().min(1).max(100),
  parentId: z.string().max(100).nullable(),
  name: z.string().min(1).max(200),
  group: groupSchema,
  role: text,
  kind: z.string().max(100),
  params: z.record(z.unknown()),
  position: vectorSchema,
  size: sizeSchema,
  rotation: vectorSchema,
  status: statusSchema,
  asset: z.string().max(1024).nullable(),
  material: text.nullable(),
  notes: text.nullable(),
  visible: z.boolean(),
  locked: z.boolean(),
};
function checkKind(
  value: { kind: string; params: unknown },
  ctx: z.RefinementCtx,
) {
  const definition = kindRegistry.get(value.kind);
  if (!definition || !definition.params.safeParse(value.params).success)
    ctx.addIssue({
      code: "custom",
      message: "Unknown kind or invalid kind params",
      path: ["params"],
    });
}
export const objectInputSchema = z
  .object(objectFields)
  .strict()
  .superRefine(checkKind);
export const sceneObjectSchema = z
  .object({ ...objectFields, provenance: z.enum(["exact", "visual only"]) })
  .strict()
  .superRefine(checkKind);
export type SceneObject = z.infer<typeof sceneObjectSchema>;
export type SceneObjectInput = z.infer<typeof objectInputSchema>;
export const settingsSchema = z
  .record(z.unknown())
  .superRefine((settings, ctx) => {
    for (const [key, value] of Object.entries(settings))
      if (!settingRegistry.get(key)?.safeParse(value).success)
        ctx.addIssue({
          code: "custom",
          message: `Unknown or invalid scene setting: ${key}`,
          path: [key],
        });
  });
export const sceneSchema = z
  .object({
    id: z.string(),
    projectId: z.string(),
    title: z.string().min(1).max(200),
    discipline: disciplineSchema,
    bounds: boundsSchema,
    revision: z.number().int().nonnegative(),
    settings: settingsSchema,
    objects: z.array(sceneObjectSchema),
  })
  .strict();
export type Scene = z.infer<typeof sceneSchema>;
const id = { id: z.string().min(1).max(100) };
export const operationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("add"), object: objectInputSchema }).strict(),
  z.object({ type: z.literal("remove"), ...id }).strict(),
  z.object({ type: z.literal("move"), ...id, position: vectorSchema }).strict(),
  z.object({ type: z.literal("resize"), ...id, size: sizeSchema }).strict(),
  z
    .object({ type: z.literal("rotate"), ...id, rotation: vectorSchema })
    .strict(),
  z
    .object({
      type: z.literal("rename"),
      ...id,
      name: z.string().min(1).max(200),
    })
    .strict(),
  z
    .object({
      type: z.literal("reparent"),
      ...id,
      parentId: z.string().nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal("set params"),
      ...id,
      params: z.record(z.unknown()),
    })
    .strict(),
  z
    .object({ type: z.literal("set status"), ...id, status: statusSchema })
    .strict(),
  z.object({ type: z.literal("set role"), ...id, role: text }).strict(),
  z
    .object({
      type: z.literal("set asset"),
      ...id,
      asset: z.string().max(1024).nullable(),
    })
    .strict(),
  z
    .object({
      type: z.literal("set material"),
      ...id,
      /** #23: set the material of one part of this object instead of the whole object. */
      partId: z.string().min(1).max(100).optional(),
      /** A palette material id once the scene has a palette; free text before that. */
      material: text.nullable(),
    })
    .strict(),
  z
    .object({ type: z.literal("set notes"), ...id, notes: text.nullable() })
    .strict(),
  z
    .object({ type: z.literal("set visible"), ...id, visible: z.boolean() })
    .strict(),
  z
    .object({ type: z.literal("set locked"), ...id, locked: z.boolean() })
    .strict(),
  z
    .object({
      type: z.literal("set scene setting"),
      key: z.string().max(100),
      value: z.unknown(),
    })
    .strict(),
]);
export type SceneOp = z.infer<typeof operationSchema>;
export const batchSchema = z
  .object({
    baseRevision: z.number().int().nonnegative(),
    ops: z
      .array(operationSchema)
      .min(1)
      .max(MAX_SCENE_OBJECTS * 2),
  })
  .strict();
export type SceneBatch = z.infer<typeof batchSchema>;
export type SceneOrigin = "drawn" | "model-proposed" | "generated asset";
export interface SceneLog {
  snapshotRequired?: boolean;
  revision: number;
  userId: string;
  source: string;
  ops: SceneOp[];
  time: string;
  provenance: Record<string, SceneObject["provenance"]>;
}
export type ViolationCode =
  | "non-finite"
  | "non-positive-size"
  | "out-of-bounds"
  | "missing-parent"
  | "parent-cycle"
  | "overlap"
  | "document-size"
  | "object-count"
  | "duplicate-id"
  | "invalid-operation"
  | "unknown-material"
  | "foreign-part"
  | "material-in-use";
export interface SceneViolation {
  code: ViolationCode;
  message: string;
  objectIds?: string[];
}
export class SceneValidationError extends Error {
  constructor(readonly violations: SceneViolation[]) {
    super(violations.map((v) => v.message).join("; "));
  }
}
export function bytes(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}
export function applyOps(scene: Scene, ops: SceneOp[]): Scene {
  const next = structuredClone(scene);
  for (const raw of ops) {
    const op = operationSchema.parse(raw);
    if (op.type === "add") {
      if (next.objects.some((o) => o.id === op.object.id))
        throw new SceneValidationError([
          {
            code: "duplicate-id",
            message: "Object id already exists",
            objectIds: [op.object.id],
          },
        ]);
      next.objects.push({ ...op.object, provenance: "exact" });
      continue;
    }
    if (op.type === "set scene setting") {
      if (!settingRegistry.get(op.key)?.safeParse(op.value).success)
        throw new Error(`Unknown or invalid scene setting: ${op.key}`);
      if (op.key === PARTS_MATERIALS_KEY) {
        // Removing a palette material that surfaces still use is refused with
        // the count, so the designer can replace it first.
        const kept = new Set(
          (op.value as PartsMaterials).materials.map((m) => m.id),
        );
        const usage = materialUsage(next);
        const removed = paletteOf(next)?.materials.filter(
          (m) => !kept.has(m.id) && (usage.get(m.id)?.count ?? 0) > 0,
        );
        if (removed?.length)
          throw new SceneValidationError(
            removed.map((m) => {
              const use = usage.get(m.id)!;
              return {
                code: "material-in-use",
                message: `Material "${m.name}" is still used by ${use.count} surface${use.count === 1 ? "" : "s"}`,
                objectIds: use.surfaces.map((s) => s.partId ?? s.objectId),
              };
            }),
          );
      }
      next.settings[op.key] = op.value;
      continue;
    }
    const target = next.objects.find((o) => o.id === op.id);
    if (!target)
      throw new SceneValidationError([
        {
          code: "invalid-operation",
          message: `Object not found: ${op.id}`,
          objectIds: [op.id],
        },
      ]);
    if (op.type === "remove") {
      next.objects = next.objects.filter((o) => o.id !== op.id);
      continue;
    }
    if (op.type === "set material") {
      const palette = paletteOf(next);
      if (
        palette &&
        op.material !== null &&
        !palette.materials.some((m) => m.id === op.material)
      )
        throw new SceneValidationError([
          {
            code: "unknown-material",
            message: `Material is not in the scene palette: ${op.material}`,
            objectIds: [op.partId ?? op.id],
          },
        ]);
      if (op.partId !== undefined) {
        const part = next.objects.find((o) => o.id === op.partId);
        if (!part || part.kind !== "part" || part.parentId !== op.id)
          throw new SceneValidationError([
            {
              code: "foreign-part",
              message: `Part ${op.partId} does not belong to ${op.id}`,
              objectIds: [op.partId, op.id],
            },
          ]);
        part.params = { ...part.params, materialId: op.material };
        checkParams(part);
        continue;
      }
    }
    const field = {
      move: "position",
      resize: "size",
      rotate: "rotation",
      rename: "name",
      reparent: "parentId",
      "set params": "params",
      "set status": "status",
      "set role": "role",
      "set asset": "asset",
      "set material": "material",
      "set notes": "notes",
      "set visible": "visible",
      "set locked": "locked",
    }[op.type];
    Object.assign(target, { [field]: (op as Record<string, unknown>)[field] });
    checkParams(target);
  }
  return next;
}
function checkParams(o: SceneObject) {
  if (!kindRegistry.get(o.kind)?.params.safeParse(o.params).success)
    throw new Error("Invalid kind params");
}
export interface Box {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}
// Right handed, Y up; origin at footprint centre/floor. Positions are box centres.
// Parent links organise objects, all transforms remain in scene/world coordinates.
export function objectBox(
  o: Pick<SceneObject, "position" | "size" | "rotation">,
): Box {
  let axes = [
    [o.size.width / 2, 0, 0],
    [0, o.size.height / 2, 0],
    [0, 0, o.size.depth / 2],
  ];
  const angles = [o.rotation.x, o.rotation.y, o.rotation.z].map(
    (v) => (v * Math.PI) / 180,
  );
  axes = axes.map((v) => {
    let [x, y, z] = v;
    let c = Math.cos(angles[0]),
      s = Math.sin(angles[0]);
    [y, z] = [y * c - z * s, y * s + z * c];
    c = Math.cos(angles[1]);
    s = Math.sin(angles[1]);
    [x, z] = [x * c + z * s, -x * s + z * c];
    c = Math.cos(angles[2]);
    s = Math.sin(angles[2]);
    [x, y] = [x * c - y * s, x * s + y * c];
    return [x, y, z];
  });
  const e = [0, 1, 2].map((i) =>
    axes.reduce((sum, a) => sum + Math.abs(a[i]), 0),
  );
  return {
    min: {
      x: o.position.x - e[0],
      y: o.position.y - e[1],
      z: o.position.z - e[2],
    },
    max: {
      x: o.position.x + e[0],
      y: o.position.y + e[1],
      z: o.position.z + e[2],
    },
  };
}
export function combinedBox(objects: SceneObject[]): Box | null {
  if (!objects.length) return null;
  const boxes = objects.map(objectBox);
  const axis = (side: "min" | "max", a: "x" | "y" | "z") =>
    (side === "min" ? Math.min : Math.max)(...boxes.map((b) => b[side][a]));
  return {
    min: { x: axis("min", "x"), y: axis("min", "y"), z: axis("min", "z") },
    max: { x: axis("max", "x"), y: axis("max", "y"), z: axis("max", "z") },
  };
}
export function distance(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
/** The scene's material palette (#23), or null before one is created. */
export function paletteOf(scene: Pick<Scene, "settings">): PartsMaterials | null {
  const value = scene.settings[PARTS_MATERIALS_KEY];
  const parsed = partsMaterialsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface MaterialSurface {
  objectId: string;
  partId: string | null;
  name: string;
}
/**
 * Where each material is used, derived from the document (never stored).
 * Keys are the value held on the surface: a palette id, or legacy free text.
 * A part with its own material is one surface; an object is one surface.
 */
export function materialUsage(
  scene: Pick<Scene, "objects">,
): Map<string, { count: number; surfaces: MaterialSurface[] }> {
  const usage = new Map<string, { count: number; surfaces: MaterialSurface[] }>();
  const push = (key: string | null | undefined, surface: MaterialSurface) => {
    if (!key) return;
    const entry = usage.get(key) ?? { count: 0, surfaces: [] };
    entry.count++;
    entry.surfaces.push(surface);
    usage.set(key, entry);
  };
  for (const o of scene.objects) {
    if (o.kind === "part")
      push(o.params.materialId as string | null, {
        objectId: o.parentId ?? o.id,
        partId: o.id,
        name: String(o.params.name ?? o.name),
      });
    else push(o.material, { objectId: o.id, partId: null, name: o.name });
  }
  return usage;
}

/**
 * The constraint a locked palette adds to every new object generation prompt
 * in this scene, or null when the palette is unlocked or absent. The object
 * prompt builder that applies it belongs to #9 (dress).
 */
export function paletteConstraint(scene: Pick<Scene, "settings">): string | null {
  const palette = paletteOf(scene);
  if (!palette?.locked || !palette.materials.length) return null;
  return `Use only these materials: ${palette.materials.map((m) => m.name).join(", ")}.`;
}

export function validateScene(scene: Scene): SceneViolation[] {
  const errors: SceneViolation[] = [];
  const add = (code: ViolationCode, message: string, ...objectIds: string[]) =>
    errors.push({ code, message, objectIds });
  const palette = paletteOf(scene);
  if (palette) {
    const known = new Set(palette.materials.map((m) => m.id));
    for (const [key, use] of Array.from(materialUsage(scene)))
      if (!known.has(key))
        add(
          "unknown-material",
          `Material is not in the scene palette: ${key}`,
          ...use.surfaces.map((s) => s.partId ?? s.objectId),
        );
  }
  if (bytes(scene) > MAX_SCENE_BYTES)
    add("document-size", `Scene exceeds ${MAX_SCENE_BYTES} bytes`);
  if (scene.objects.length > MAX_SCENE_OBJECTS) {
    add("object-count", `Scene exceeds ${MAX_SCENE_OBJECTS} objects`);
    return errors;
  }
  const ids = new Map(scene.objects.map((o) => [o.id, o]));
  if (ids.size !== scene.objects.length)
    add("duplicate-id", "Duplicate object ids");
  for (const o of scene.objects) {
    if (
      ![
        ...Object.values(o.position),
        ...Object.values(o.rotation),
        ...Object.values(o.size),
      ].every(Number.isFinite)
    ) {
      add("non-finite", "Transform contains a non-finite number", o.id);
      continue;
    }
    if (Object.values(o.size).some((v) => v <= 0))
      add("non-positive-size", "Object size must be positive metres", o.id);
    if (o.parentId && !ids.has(o.parentId))
      add("missing-parent", "Parent does not exist", o.id);
    if (o.kind === "part" && !o.parentId)
      add("missing-parent", "A part needs the object it belongs to", o.id);
    const seen = new Set([o.id]);
    let parent = o.parentId;
    while (parent && ids.has(parent)) {
      if (seen.has(parent)) {
        add("parent-cycle", "Parent cycle", o.id);
        break;
      }
      seen.add(parent);
      parent = ids.get(parent)!.parentId;
    }
    const box = objectBox(o),
      b = scene.bounds,
      eps = 1e-7;
    if (
      kindRegistry.get(o.kind)?.bounds &&
      (box.min.x < -b.width / 2 - eps ||
        box.max.x > b.width / 2 + eps ||
        box.min.z < -b.depth / 2 - eps ||
        box.max.z > b.depth / 2 + eps ||
        box.min.y < -eps ||
        box.max.y > b.height + eps)
    )
      add("out-of-bounds", "Object lies outside the footprint or height", o.id);
  }
  // Conservative rotated AABBs. Only sibling objects of the same group collide;
  // parent/child and cross-group intersections are intentional. Touching is allowed.
  for (let i = 0; i < scene.objects.length; i++)
    for (let j = i + 1; j < scene.objects.length; j++) {
      const a = scene.objects[i],
        b = scene.objects[j];
      if (
        a.group !== b.group ||
        a.parentId !== b.parentId ||
        !kindRegistry.get(a.kind)?.overlap ||
        !kindRegistry.get(b.kind)?.overlap
      )
        continue;
      const aa = objectBox(a),
        bb = objectBox(b);
      if (
        (["x", "y", "z"] as const).every(
          (k) =>
            Math.min(aa.max[k], bb.max[k]) - Math.max(aa.min[k], bb.min[k]) >
            1e-7,
        )
      )
        add("overlap", "Sibling objects in the same group overlap", a.id, b.id);
    }
  return errors;
}

export const sceneReplacementSchema = z.object({
  baseRevision: z.number().int().nonnegative(),
  objects: z.array(objectInputSchema).max(MAX_SCENE_OBJECTS),
  title: z.string().min(1).max(200).optional(),
  discipline: disciplineSchema.optional(), bounds: boundsSchema.optional(), settings: settingsSchema.optional(),
}).strict();
