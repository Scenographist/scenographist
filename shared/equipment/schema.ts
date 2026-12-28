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

/** A straight length is the older `lighting_position` of type truss, because lights hang on that. */
export const trussTypes = ["tower", "corner"] as const, trussSections = ["square", "triangle", "flat"] as const;
export const trussParamsSchema = z.object({ version, type: z.enum(trussTypes), section: z.enum(trussSections) }).strict();
export type TrussParams = z.infer<typeof trussParamsSchema>;
/** Object IDs are kept when the object goes, so the missing end can be named. */
const objectId = z.string().min(1).max(100);
export const riggingPointParamsSchema = z.object({ version }).strict();
export type RiggingPointParams = z.infer<typeof riggingPointParamsSchema>;
export const hoistTypes = ["electric hoist", "hand hoist", "dead hang"] as const;
export const hoistParamsSchema = z
  .object({
    version,
    type: z.enum(hoistTypes),
    /** One point, or two to four for a bridle. */
    pointIds: z.array(objectId).max(4).refine((ids) => new Set(ids).size === ids.length, "A point can be used once"),
    loadId: objectId.nullable(),
  })
  .strict();
export type HoistParams = z.infer<typeof hoistParamsSchema>;
export const distributionTypes = ["power distro", "dimmer", "network node", "lighting console", "sound console", "video console"] as const;
export const distributionParamsSchema = z
  .object({ version, type: z.enum(distributionTypes), /** Null when unknown. */ outlets: z.number().int().min(1).max(1000).nullable(), figures: figuresSchema })
  .strict();
export type DistributionParams = z.infer<typeof distributionParamsSchema>;
export const cableTypes = ["power", "data", "audio", "video"] as const;
/** The object's position is the cable's handle; the run itself follows the two ends. */
export const cableParamsSchema = z
  .object({
    version,
    type: z.enum(cableTypes),
    fromId: objectId.nullable(),
    toId: objectId.nullable(),
    /** Height the run is laid at (0 is the floor), or null for straight from end to end. */
    level: z.number().finite().min(-50).max(200).nullable(),
    /** Whether the run passes the handle's position. */
    bend: z.boolean(),
    /** Added to the drawn length, metres. */
    allowance: z.number().finite().min(0).max(1000),
  })
  .strict();
export type CableParams = z.infer<typeof cableParamsSchema>;

/** Where people stand. The object's box is the area; its underside is the floor they stand on. */
export const standingAreaParamsSchema = z
  .object({ version, section: z.string().trim().min(1).max(20), /** People a square metre, as drawn. */ density: z.number().finite().min(0.05).max(6), eyeHeight: z.number().finite().min(0.5).max(2.2) })
  .strict();
export type StandingAreaParams = z.infer<typeof standingAreaParamsSchema>;

export interface TypedEquipmentParams {
  standing_area: StandingAreaParams;
  truss: TrussParams;
  rigging_point: RiggingPointParams;
  hoist: HoistParams;
  distribution: DistributionParams;
  cable: CableParams;
  loudspeaker: LoudspeakerParams;
  projector: ProjectorParams;
  projection_surface: ProjectionSurfaceParams;
  led_screen: LedScreenParams;
}
// Speakers, projectors, rigging and control stand or hang outside the playing
// area as well as in it, so only screens are held to it. None is refused for overlap: a screen touches its frame.
const kinds: { [K in TypedEquipmentKind]: { params: z.ZodType<TypedEquipmentParams[K]>; bounds: boolean } } = {
  loudspeaker: { params: loudspeakerParamsSchema, bounds: false },
  projector: { params: projectorParamsSchema, bounds: false },
  projection_surface: { params: projectionSurfaceParamsSchema, bounds: true },
  led_screen: { params: ledScreenParamsSchema, bounds: true },
  truss: { params: trussParamsSchema, bounds: false },
  rigging_point: { params: riggingPointParamsSchema, bounds: false },
  hoist: { params: hoistParamsSchema, bounds: false },
  distribution: { params: distributionParamsSchema, bounds: false },
  cable: { params: cableParamsSchema, bounds: false },
  standing_area: { params: standingAreaParamsSchema, bounds: false },
};
for (const [kind, { params, bounds }] of Object.entries(kinds)) registerKind(kind, { params, overlap: false, bounds });

/** The object's params when it is of this kind; a stored scene has already been checked against the schema. */
export function paramsOf<K extends TypedEquipmentKind>(o: Pick<SceneObject, "kind" | "params">, kind: K): TypedEquipmentParams[K] | null {
  return o.kind === kind ? (o.params as unknown as TypedEquipmentParams[K]) : null;
}
