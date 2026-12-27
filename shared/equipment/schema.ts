/**
 * Production equipment (#1147): one contract for every kind that is hired or
 * bought rather than built. See docs/equipment.md.
 *
 * The object's own size, position and rotation are the only record of those;
 * params never repeat them. The front is the object's local +Z, as for
 * furniture, and a lens or horn sits in the middle of the front face. Params
 * carry a version, so a later shape can be told from this one, and say where
 * their figures come from. Nothing here is an acoustic, optical, electrical
 * or rigging check.
 */
import { z } from "zod";
import { registerKind, type SceneObject } from "../scene";
import type { TypedEquipmentKind } from "./kinds";

const version = z.literal(1);
const pixels = z.number().int().min(1).max(100000);
const metres = z.number().finite().min(0.001).max(1000);
/** Generic figures are placeholders; the other two must name what they were read from. */
export const figuresSchema = z
  .object({ basis: z.enum(["generic", "supplied", "measured"]), reference: z.string().trim().max(300) })
  .strict()
  .refine((f) => f.basis === "generic" || f.reference.length > 0, "Supplied or measured figures need a reference");
export type Figures = z.infer<typeof figuresSchema>;
export const GENERIC: Figures = { basis: "generic", reference: "" };

export const loudspeakerTypes = ["point source", "line array", "subwoofer", "fill", "monitor"] as const;
export const loudspeakerParamsSchema = z
  .object({
    version,
    type: z.enum(loudspeakerTypes),
    /** Nominal full angles about the front in degrees, or null where none is given. */
    horizontalAngle: z.number().finite().min(1).max(360).nullable(),
    verticalAngle: z.number().finite().min(1).max(180).nullable(),
    figures: figuresSchema,
  })
  .strict();
export type LoudspeakerParams = z.infer<typeof loudspeakerParamsSchema>;

const ratio = z.number().finite().min(0.05).max(100);
export const projectorParamsSchema = z
  .object({
    version,
    /** Distance from the lens divided by image width: the lens range, and where it is set. */
    throwMin: ratio,
    throwMax: ratio,
    throwRatio: ratio,
    /** How far the image centre moves off the axis, in image widths and image heights; right and up are positive. */
    shiftX: z.number().finite().min(-2).max(2),
    shiftY: z.number().finite().min(-2).max(2),
    pixelsWide: pixels,
    pixelsHigh: pixels,
    /** As stated by its source; null when unknown. */
    lumens: z.number().finite().positive().max(1_000_000).nullable(),
    figures: figuresSchema,
  })
  .strict()
  .refine((p) => p.throwMin <= p.throwRatio && p.throwRatio <= p.throwMax, "The throw ratio must lie within the lens range");
export type ProjectorParams = z.infer<typeof projectorParamsSchema>;

export const surfaceTypes = ["screen", "gauze", "scenery"] as const;
export const projectionSurfaceParamsSchema = z
  .object({ version, type: z.enum(surfaceTypes), projection: z.enum(["front", "rear", "both"]) })
  .strict();
export type ProjectionSurfaceParams = z.infer<typeof projectionSurfaceParamsSchema>;

export const ledScreenParamsSchema = z
  .object({
    version,
    cabinetWidth: metres,
    cabinetHeight: metres,
    /** Pixels across and up one cabinet; both null when unknown. */
    pixelsWide: pixels.nullable(),
    pixelsHigh: pixels.nullable(),
    figures: figuresSchema,
  })
  .strict()
  .refine((p) => (p.pixelsWide === null) === (p.pixelsHigh === null), "Give both pixel counts or neither");
export type LedScreenParams = z.infer<typeof ledScreenParamsSchema>;

export interface TypedEquipmentParams {
  loudspeaker: LoudspeakerParams;
  projector: ProjectorParams;
  projection_surface: ProjectionSurfaceParams;
  led_screen: LedScreenParams;
}
// Speakers hang over the house and projectors stand in it, so neither is held
// to the playing area. None is refused for overlap: a screen touches its frame.
const kinds: { [K in TypedEquipmentKind]: { params: z.ZodType<TypedEquipmentParams[K]>; bounds: boolean } } = {
  loudspeaker: { params: loudspeakerParamsSchema, bounds: false },
  projector: { params: projectorParamsSchema, bounds: false },
  projection_surface: { params: projectionSurfaceParamsSchema, bounds: true },
  led_screen: { params: ledScreenParamsSchema, bounds: true },
};
for (const [kind, { params, bounds }] of Object.entries(kinds)) registerKind(kind, { params, overlap: false, bounds });

/** The object's params when it is of this kind; a stored scene has already been checked against the schema. */
export function paramsOf<K extends TypedEquipmentKind>(o: Pick<SceneObject, "kind" | "params">, kind: K): TypedEquipmentParams[K] | null {
  return o.kind === kind ? (o.params as unknown as TypedEquipmentParams[K]) : null;
}
