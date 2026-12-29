import { z } from "zod";
import {
  boundsSchema,
  disciplineSchema,
  MAX_SCENE_OBJECTS,
  type SceneObjectInput,
} from "./scene";
import { assumedSizeSchema, holdingSize } from "./assumed-sizes";
import { modelProposalSchema, proposalSchema } from "./breakdown-proposal";
export const REFERENCE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const MAX_REFERENCE_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_REFERENCE_TOTAL_BYTES = 15 * 1024 * 1024;
/** A row as a model may answer it: a model never says which sizes are assumed. */
const modelBreakdownRowSchema = z
  .object({
    element: z.string().trim().min(1).max(200),
    type: z.enum(["set", "prop", "light", "people"]),
    quantity: z.number().int().min(1).max(MAX_SCENE_OBJECTS),
    size: boundsSchema,
    material: z.string().max(1000),
    sourcePhrase: z.string().max(10000).nullable(),
  })
  .strict();
export const breakdownRowInputSchema = modelBreakdownRowSchema
  .extend({
    /** The sizes nobody gave. Missing: not recorded. `{}`: checked, nothing assumed.
     * Not `assumed` below, which says the phrase is not in the brief. */
    assumedSize: assumedSizeSchema.optional(),
  })
  .strict();
export const breakdownRowSchema = breakdownRowInputSchema
  .extend({
    source: z
      .object({
        start: z.number().int().nonnegative(),
        end: z.number().int().positive(),
      })
      .strict()
      .nullable(),
    assumed: z.boolean(),
  })
  .strict();
export const breakdownHeaderSchema = z
  .object({
    period: z.string().max(200),
    mood: z.string().max(500),
    palette: z.array(z.string().max(100)).max(12),
    performerCount: z.number().int().min(0).max(10000),
  })
  .strict();
export const modelBreakdownSchema = z
  .object({
    header: breakdownHeaderSchema,
    rows: z.array(modelBreakdownRowSchema).max(MAX_SCENE_OBJECTS),
    missing: z.array(z.string().max(300)).max(10),
    /** Optional rooms, placements, ambience and cues (breakdown-proposal.ts). A response without it is the legacy shape. */
    proposal: modelProposalSchema.optional(),
  })
  .strict();
export type BreakdownRow = z.infer<typeof breakdownRowSchema>;
export type BreakdownHeader = z.infer<typeof breakdownHeaderSchema>;
export const breakdownSchema = z
  .object({
    id: z.string(),
    projectId: z.string(),
    sceneId: z.string().nullable(),
    brief: z.string(),
    discipline: disciplineSchema,
    fixedDimensions: boundsSchema.nullable(),
    referenceKeys: z.array(z.string()).max(6),
    header: breakdownHeaderSchema,
    rows: z.array(breakdownRowSchema),
    status: z.enum(["working", "draft", "confirmed", "failed"]),
    modelId: z.string(),
    durationMs: z.number().nullable(),
    error: z.string().nullable(),
    quotedCredits: z.number().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    proposal: proposalSchema.nullable(),
  })
  .strict();
export type Breakdown = z.infer<typeof breakdownSchema>;
export const createBreakdownSchema = z
  .object({
    projectId: z.string().min(1),
    brief: z.string().min(1).max(20000),
    discipline: disciplineSchema,
    referenceKeys: z.array(z.string().max(1024)).max(6).default([]),
    fixedDimensions: boundsSchema.optional(),
  })
  .strict();
export const patchBreakdownSchema = z
  .object({
    rows: z
      .array(breakdownRowInputSchema)
      .min(1)
      .max(MAX_SCENE_OBJECTS)
      .optional(),
    header: breakdownHeaderSchema.optional(),
    /** The whole edited proposal; refused if it refers to a missing room or row. */
    proposal: proposalSchema.optional(),
    /** The draft's updatedAt as the client last read it; a later edit refuses with 409. */
    expectedUpdatedAt: z.string().max(40).optional(),
  })
  .strict();
/** Confirm body: optionally the updatedAt of the draft the user reviewed, and a
 * name for the scene, which is read but not used yet. */
export const confirmBreakdownSchema = z
  .object({
    expectedUpdatedAt: z.string().max(40).optional(),
    title: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
/** The model id stored for a draft a person wrote: no model ran and nothing was quoted. */
export const MANUAL_BREAKDOWN_MODEL = "manual";
/**
 * A draft written by hand (#6): the same rows, header and proposal shapes a
 * model would return, validated the same way, with no model call.
 */
export const manualBreakdownSchema = z
  .object({
    requestId: z.uuid().optional(),
    projectId: z.string().min(1),
    brief: z.string().min(1).max(20000),
    discipline: disciplineSchema,
    fixedDimensions: boundsSchema.optional(),
    header: breakdownHeaderSchema.optional(),
    rows: z.array(breakdownRowInputSchema).min(1).max(MAX_SCENE_OBJECTS),
    proposal: proposalSchema.optional(),
  })
  .strict();
export const deterministicBreakdownSchema = manualBreakdownSchema.omit({ rows: true, header: true, proposal: true });
export function normalizeBreakdownRows(
  input: unknown,
  brief: string,
  fixedDimensions?: z.infer<typeof boundsSchema> | null,
): BreakdownRow[] {
  const rows = z
    .array(breakdownRowInputSchema)
    .max(MAX_SCENE_OBJECTS)
    .parse(input);
  if (rows.reduce((n, r) => n + r.quantity, 0) > MAX_SCENE_OBJECTS)
    throw new Error(`Breakdown exceeds ${MAX_SCENE_OBJECTS} objects`);
  return rows.map((row) => {
    if (
      fixedDimensions &&
      (["width", "depth", "height"] as const).some(
        (axis) => row.size[axis] > fixedDimensions[axis],
      )
    )
      throw new Error(`${row.element} is larger than the fixed dimensions`);
    const start = row.sourcePhrase?.trim() ? brief.indexOf(row.sourcePhrase) : -1;
    const source =
      start >= 0 ? { start, end: start + row.sourcePhrase!.length } : null;
    return {
      ...row,
      // A mark ends when its size changes.
      ...(row.assumedSize ? { assumedSize: holdingSize(row.size, row.assumedSize) } : {}),
      sourcePhrase: source ? row.sourcePhrase : null,
      source,
      assumed: !source,
    };
  });
}
// Deterministic shelf placement; model coordinates are never accepted.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/**
 * An object name within the scene's 200-unit limit; a numbered unit keeps its
 * number. The element is cut only between whole characters (grapheme clusters),
 * so no surrogate half or detached combining mark is ever emitted.
 */
export function unitName(element: string, unit: number | null, limit = 200) {
  if (unit === null) return element;
  const suffix = ` ${unit}`;
  if (element.length + suffix.length <= limit) return `${element}${suffix}`;
  let kept = "";
  for (const { segment } of Array.from(graphemes.segment(element))) {
    if (kept.length + segment.length + suffix.length > limit) break;
    kept += segment;
  }
  return `${kept.trimEnd()}${suffix}`;
}
export function layoutBreakdown(
  rows: BreakdownRow[],
  fixedDimensions?: Breakdown["fixedDimensions"],
) {
  const count = rows.reduce((n, r) => n + r.quantity, 0);
  if (!count || count > MAX_SCENE_OBJECTS)
    throw new Error(`Choose between 1 and ${MAX_SCENE_OBJECTS} objects`);
  const area = rows.reduce(
    (n, r) => n + r.quantity * r.size.width * r.size.depth,
    0,
  );
  const width =
    fixedDimensions?.width ??
    Math.max(...rows.map((r) => r.size.width), Math.sqrt(area) * 1.5);
  const height =
    fixedDimensions?.height ?? Math.max(...rows.map((r) => r.size.height));
  let x = 0,
    z = 0,
    rowDepth = 0;
  const placed: SceneObjectInput[] = [];
  for (const row of rows)
    for (let unit = 0; unit < row.quantity; unit++) {
      if (x + row.size.width > width + 1e-7) {
        x = 0;
        z += rowDepth;
        rowDepth = 0;
      }
      placed.push({
        id: `breakdown-${placed.length + 1}`,
        name: unitName(row.element, row.quantity > 1 ? unit + 1 : null),
        parentId: null,
        group:
          row.type === "prop"
            ? "props"
            : row.type === "light"
              ? "lights"
              : row.type,
        role: row.element,
        kind: "box",
        params: {},
        position: {
          x: x + row.size.width / 2,
          y: row.size.height / 2,
          z: z + row.size.depth / 2,
        },
        size: row.size,
        rotation: { x: 0, y: 0, z: 0 },
        status: "blockout",
        asset: null,
        material: row.material || null,
        notes: null,
        visible: true,
        locked: false,
      });
      x += row.size.width;
      rowDepth = Math.max(rowDepth, row.size.depth);
    }
  const depth = fixedDimensions?.depth ?? z + rowDepth;
  for (const object of placed) {
    object.position.x -= width / 2;
    object.position.z -= depth / 2;
  }
  return {
    bounds: { width, depth, height },
    objects: placed,
    summary: { elementCount: count, width, depth, height },
  };
}
export function breakdownSummary(
  rows: BreakdownRow[],
  fixed?: Breakdown["fixedDimensions"],
) {
  if (!rows.length)
    return {
      elementCount: 0,
      width: fixed?.width ?? 0,
      depth: fixed?.depth ?? 0,
      height: fixed?.height ?? 0,
    };
  return layoutBreakdown(rows, fixed).summary;
}
