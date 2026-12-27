import { z } from "zod";
import { confirmationSchema } from "./confirmation";

/**
 * #22: the product's own shape for a layout predicted from one image.
 * A host adapter (Deliverable 2) maps its response into this shape; a result
 * that does not match fails the job instead of being saved.
 *
 * Lengths are in layout units; `scale` converts them to metres (metres per
 * unit). Positions are box centres, right handed, Y up, origin at the
 * footprint centre on the floor, as in shared/scene.ts.
 */
const finite = z.number().finite();
const vec = z.object({ x: finite, y: finite, z: finite }).strict();
export const layoutObjectSchema = z
  .object({
    id: z.string().min(1).max(60).regex(/^[A-Za-z0-9_-]+$/),
    label: z.string().min(1).max(200).optional(),
    centre: vec,
    size: z
      .object({
        width: finite.positive(),
        depth: finite.positive(),
        height: finite.positive(),
      })
      .strict(),
    rotation: vec,
    confidence: z.number().min(0).max(1).optional(),
    /**
     * #31: R2 key of the object's reconstructed mesh (GLB) and splat (PLY),
     * written by the layout host under the job's own folder. Checked again
     * against that folder before anything is applied.
     */
    assetKey: z.string().min(1).max(1024).optional(),
    splatKey: z.string().min(1).max(1024).optional(),
  })
  .strict();
export const layoutResultSchema = z
  .object({
    scale: finite.positive().max(1000).default(1),
    objects: z.array(layoutObjectSchema).min(1).max(500),
  })
  .strict()
  .superRefine((r, ctx) => {
    const ids = new Set(r.objects.map((o) => o.id));
    if (ids.size !== r.objects.length)
      ctx.addIssue({ code: "custom", message: "Duplicate layout object ids" });
  });
export type LayoutObject = z.infer<typeof layoutObjectSchema>;
export type LayoutResult = z.infer<typeof layoutResultSchema>;

export const startImageLayoutSchema = z
  .object({
    assetKey: z.string().min(1).max(1024),
    /** Metres per layout unit, overriding the result's own scale. */
    scale: finite.positive().max(1000).optional(),
    confirm: confirmationSchema.optional(),
  })
  .strict();
export const applyImageLayoutSchema = z
  .object({
    baseRevision: z.number().int().nonnegative(),
    objectIds: z.array(z.string().min(1).max(60)).min(1).max(500),
  })
  .strict();

/** #31: a result's files must sit in the job's own folder. */
export function layoutKeysProblem(result: { objects: { id: string; assetKey?: string; splatKey?: string }[] }, folder: string) {
  for (const o of result.objects)
    for (const key of [o.assetKey, o.splatKey])
      if (key !== undefined && (!key.startsWith(folder) || key.includes("..")))
        return `Layout object ${o.id} names a file outside the job's folder`;
  return null;
}

export const IMAGE_LAYOUT_NOTICE =
  "Draft layout from one image. Positions and sizes are estimates, not measured space.";
