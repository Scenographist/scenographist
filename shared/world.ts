/**
 * World layer (#12): a Gaussian-splat environment around the set, stored as a
 * scene object of kind "world" in the World group. Overlap and bounds checks
 * are off for this kind; the server tags every world "visual only".
 */
import { z } from "zod";
import { qualitySchema } from "./dress";
import type { SceneObjectInput } from "./scene";

export const worldSources = ["text", "image", "panorama", "scan", "blockout"] as const;
export type WorldSource = (typeof worldSources)[number];
export const worldStates = ["empty", "queued", "running", "succeeded", "failed"] as const;
const finite = z.number().finite();
const positive = finite.positive().max(100000);
const key = z.string().min(1).max(1024).nullable();

export const worldParamsSchema = z
  .object({
    source: z.enum(worldSources),
    prompt: z.string().max(2000).nullable(),
    quality: qualitySchema,
    state: z.enum(worldStates),
    /** The provider's reason, in plain words, when a run failed. */
    error: z.string().max(500).nullable(),
    /** Correlates an asynchronous provider run with the current node request. */
    generationTag: z.string().uuid().nullable().optional(),
    /** Cut-away box in scene metres; null shows the whole world. */
    clip: z
      .object({
        centre: z.object({ x: finite, y: finite, z: finite }).strict(),
        size: z
          .object({ width: positive, depth: positive, height: positive })
          .strict(),
      })
      .strict()
      .nullable(),
    /** Stops applied to the splat only. */
    exposure: finite.min(-4).max(4),
    /** Multiplied into the splat colour only. */
    tint: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    pointCount: z.number().int().nonnegative().nullable(),
    byteSize: z.number().int().nonnegative().nullable(),
    splatKey: key,
    splatFormat: z.string().max(10).nullable(),
    colliderKey: key,
    meshKey: key,
    showCollider: z.boolean(),
    /**
     * Placement of the splat against the metre-true set. metricScale and
     * groundOffset come from the World API's semantics_metadata
     * (metric_scale_factor, ground_plane_offset); null means 1 and 0. flipY
     * turns a y-down splat (World API SPZ, INRIA PLY) upright; it defaults to
     * on. Optional so worlds stored before these fields stay valid.
     */
    metricScale: positive.nullable().optional(),
    groundOffset: finite.min(-1000).max(1000).nullable().optional(),
    /**
     * The provider's ground_plane_offset as it arrived, kept apart from the
     * editable groundOffset so "Align ground to floor deck" can restore it.
     * Written only by the generation pipeline; the Worker carries the stored
     * value over any user edit. Null or absent: no provider value.
     */
    providerGroundOffset: finite.min(-1000).max(1000).nullable().optional(),
    flipY: z.boolean().optional(),
    /**
     * Placement rotation in degrees about the scene's +Y (up) axis, applied to
     * the splat and the collider together. Absent means 0 (worlds stored
     * before #162).
     */
    yaw: finite.min(-360).max(360).optional(),
    /** Scans only: from the designer, not file metadata. */
    capturedAt: z.string().max(40).nullable(),
    location: z.string().max(200).nullable(),
  })
  .strict();
export type WorldParams = z.infer<typeof worldParamsSchema>;

export function defaultWorldParams(over: Partial<WorldParams> = {}): WorldParams {
  return {
    source: "text",
    prompt: null,
    quality: "draft",
    state: "empty",
    error: null,
    clip: null,
    exposure: 0,
    tint: "#ffffff",
    pointCount: null,
    byteSize: null,
    splatKey: null,
    splatFormat: null,
    colliderKey: null,
    meshKey: null,
    showCollider: false,
    capturedAt: null,
    location: null,
    ...over,
  };
}

/** Splat formats Spark loads directly; uploads are refused otherwise. */
export const SPLAT_EXTENSIONS = ["ply", "spz", "splat", "ksplat", "sog"] as const;
/** One streamed PUT through the Worker (recorded on #12): 100 MB. */
export const MAX_SPLAT_BYTES = 100 * 1024 * 1024;
/**
 * Point budgets. A Draft world is the World API's 500k SPZ; the phone layout
 * (390 × 844) takes the 100k–150k tier. Not yet measured on a phone GPU.
 */
export const DRAFT_POINT_BUDGET = 500_000;
export const FINAL_POINT_BUDGET = 2_000_000;
export const PHONE_POINT_BUDGET = 150_000;
export type WorldLayout = "desktop" | "phone";
export function pointBudget(layout: WorldLayout, quality: "draft" | "final") {
  return layout === "phone" ? PHONE_POINT_BUDGET : quality === "draft" ? DRAFT_POINT_BUDGET : FINAL_POINT_BUDGET;
}
/** Full detail, reduced level of detail, or not loaded at all. */
export function worldLoad(pointCount: number | null, layout: WorldLayout, quality: "draft" | "final") {
  const budget = pointBudget(layout, quality);
  if (pointCount === null) return { mode: layout === "phone" ? "not-loaded" as const : "full" as const, lodScale: 1, budget };
  if (pointCount <= budget) return { mode: "full" as const, lodScale: 1, budget };
  // Conservative admission policy, not a claim that lodScale caps memory or points.
  // SparkRenderer's shared lodSplatCount sets the actual LOD target.
  const lodScale = budget / pointCount;
  return lodScale >= 0.25 ? { mode: "reduced" as const, lodScale, budget } : { mode: "not-loaded" as const, lodScale: 0, budget };
}

/** The transform that places a world's splat and collider in scene metres. */
export function worldFrame(params: Pick<WorldParams, "metricScale" | "groundOffset" | "flipY" | "yaw">) {
  return {
    scale: params.metricScale ?? 1,
    groundOffset: params.groundOffset ?? 0,
    flipX: (params.flipY ?? true) ? Math.PI : 0,
    /** Radians about scene +Y, applied after the upright flip. */
    yaw: ((params.yaw ?? 0) * Math.PI) / 180,
  };
}

/** Wrap degrees into (-180, 180], so repeated quarter turns stay in range. */
export function normalizeYaw(degrees: number) {
  const d = ((degrees % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
}
export const BAKED_LIGHTING = "Lighting in a world is baked. Lights you add affect mesh objects only.";

/** A new, empty world node covering the scene footprint (the World group). */
export function newWorldObject(
  id: string,
  bounds: { width: number; depth: number; height: number },
  name = "World",
  params: Partial<WorldParams> = {},
): SceneObjectInput {
  return {
    id,
    parentId: null,
    name,
    group: "world" as const,
    role: "environment",
    kind: "world",
    params: defaultWorldParams(params),
    position: { x: 0, y: bounds.height / 2, z: 0 },
    size: { ...bounds },
    rotation: { x: 0, y: 0, z: 0 },
    status: "blockout" as const,
    asset: null,
    material: null,
    notes: null,
    visible: true,
    locked: false,
  };
}

/** Bytes as "12.4 MB". */
export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
