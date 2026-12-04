// Stage lens (#16): seating, lighting positions, fixtures, masking and
// scene.settings['lens-stage'].
import { z } from "zod";
import {
  registerKind,
  registerSceneRule,
  registerSceneSetting,
  type Scene,
} from "../../scene";

const metres = z.number().finite().positive().max(1000);
export const seatingBlockParamsSchema = z
  .object({
    section: z.string().min(1).max(60),
    rows: z.number().int().positive().max(60),
    seatsPerRow: z.number().int().positive().max(120),
    rowSpacing: metres,
    seatSpacing: metres,
    floorLevel: z.number().finite().min(-50).max(100),
    risePerRow: z.number().finite().min(0).max(5),
    eyeHeight: metres,
    firstRow: z.string().regex(/^[A-Z]$/),
    firstSeat: z.number().int().positive().max(9999),
  })
  .strict();
export type SeatingBlockParams = z.infer<typeof seatingBlockParamsSchema>;
export const lightingPositionParamsSchema = z
  .object({
    type: z.enum(["bar", "truss"]),
    label: z.string().min(1).max(40),
    length: metres,
    height: metres,
  })
  .strict();
export type LightingPositionParams = z.infer<typeof lightingPositionParamsSchema>;
export const fixtureTypes = ["profile", "fresnel", "wash", "moving head"] as const;
export const fixtureParamsSchema = z
  .object({
    type: z.enum(fixtureTypes),
    mode: z.string().min(1).max(60),
    channel: z.number().int().positive().max(99999),
    universe: z.number().int().positive().max(32767),
    address: z.number().int().min(1).max(512),
    colour: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    purpose: z.string().max(200),
    positionId: z.string().max(100).nullable(),
    offset: z.number().finite().min(0).max(1000),
    focus: z
      .object({
        x: z.number().finite(),
        y: z.number().finite(),
        z: z.number().finite(),
      })
      .strict(),
    beamAngle: z.number().finite().min(1).max(120),
  })
  .strict();
export type FixtureParams = z.infer<typeof fixtureParamsSchema>;
export const maskingParamsSchema = z
  .object({
    type: z.enum(["border", "leg"]),
    width: metres,
    height: metres,
  })
  .strict();
export type MaskingParams = z.infer<typeof maskingParamsSchema>;

// Seat rows on a rake sit in front of the stage footprint, and fixtures hang
// on bars, so neither is refused for bounds or overlap.
registerKind("seating_block", {
  params: seatingBlockParamsSchema,
  overlap: false,
  bounds: false,
});
registerKind("lighting_position", {
  params: lightingPositionParamsSchema,
  overlap: false,
  bounds: false,
});
registerKind("fixture", {
  params: fixtureParamsSchema,
  overlap: false,
  bounds: false,
});
registerKind("masking", { params: maskingParamsSchema, overlap: false, bounds: true });

const point = z
  .object({ x: z.number().finite(), z: z.number().finite() })
  .strict();
export const stageSettingsSchema = z
  .object({
    actingArea: z.array(point).min(3).max(64),
    targetHeight: z.number().finite().min(0).max(5),
  })
  .strict();
export type StageSettings = z.infer<typeof stageSettingsSchema>;
registerSceneSetting("lens-stage", stageSettingsSchema);
export function stageSettings(scene: Pick<Scene, "settings" | "bounds">): StageSettings {
  const parsed = stageSettingsSchema.safeParse(scene.settings["lens-stage"]);
  if (parsed.success) return parsed.data;
  const w = scene.bounds.width / 2 - 0.5,
    d = scene.bounds.depth / 2 - 0.5;
  return {
    actingArea: [
      { x: -w, z: -d },
      { x: w, z: -d },
      { x: w, z: d },
      { x: -w, z: d },
    ],
    targetHeight: 1,
  };
}
registerSceneRule("lens-stage-fixture-position", (scene) => {
  const positions = new Set(
    scene.objects.filter((o) => o.kind === "lighting_position").map((o) => o.id),
  );
  return scene.objects
    .filter((o) => o.kind === "fixture")
    .filter((o) => {
      const id = (o.params as FixtureParams).positionId;
      return id !== null && !positions.has(id);
    })
    .map((o) => ({
      code: "invalid-reference" as const,
      message: `${o.name} hangs on a lighting position that does not exist`,
      objectIds: [o.id],
    }));
});
