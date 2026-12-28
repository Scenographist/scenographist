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
const dmxAddress = z.number().int().min(1).max(512);
const dmxBreak = z.number().int().min(1).max(8);
const authoredDmx = z.object({
  channels: z.array(z.object({
    attribute: z.enum(["Dimmer", "Pan", "Tilt"]), break: dmxBreak,
    offsets: z.array(dmxAddress).min(1).max(2),
  }).strict()).min(1).max(3),
  additionalBreaks: z.array(z.object({
    break: dmxBreak.min(2), universe: z.number().int().min(1).max(32767), address: dmxAddress,
  }).strict()).max(7),
}).strict().superRefine((value, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  const used = new Set<number>();
  for (const channel of value.channels) for (const offset of channel.offsets) {
    const id = channel.break * 512 + offset;
    if (used.has(id)) issue("Duplicate physical DMX offset");
    used.add(id);
  }
  const declared = [1, ...value.additionalBreaks.map(b => b.break)];
  const required = new Set(value.channels.map(ch => ch.break));
  if (new Set(declared).size !== declared.length || declared.length !== required.size || declared.some(n => !required.has(n)))
    issue("DMX breaks must match the authored channels");
  if (new Set(value.channels.map(c => c.attribute)).size !== value.channels.length) issue("Repeated fixture attribute");
});
/** Highest channel, universe and DMX address a fixture may be patched to; each starts at 1. */
export const PATCH_LIMITS = { channel: 99999, universe: 32767, address: 512 } as const;
export const gobos = ["breakup", "window", "bars", "dots"] as const;
export type Gobo = (typeof gobos)[number];
export const fixtureParamsSchema = z
  .object({
    type: z.enum(fixtureTypes),
    mode: z.string().min(1).max(60),
    channel: z.number().int().positive().max(PATCH_LIMITS.channel),
    universe: z.number().int().positive().max(PATCH_LIMITS.universe),
    address: z.number().int().min(1).max(PATCH_LIMITS.address),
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
    authoredDmx: authoredDmx.optional(),
    // Light output and optics (#1152). All optional: a fixture saved before them reads as it did.
    /** Lumens out of the fixture. */
    lumens: z.number().finite().positive().max(1_000_000).optional(),
    /** Saved dimmer level, 0 to 1. */
    level: z.number().finite().min(0).max(1).optional(),
    /** Full angle where the light is a tenth of its peak; `beamAngle` is where it is half. */
    fieldAngle: z.number().finite().min(1).max(170).optional(),
    zoomMin: z.number().finite().min(1).max(120).optional(),
    zoomMax: z.number().finite().min(1).max(120).optional(),
    /** Kelvin, before the colour above filters it. */
    colourTemperature: z.number().finite().min(1700).max(20_000).optional(),
    gobo: z.enum(gobos).optional(),
    goboTurn: z.number().finite().min(-360).max(360).optional(),
  })
  .strict()
  .refine((p) => p.fieldAngle === undefined || p.fieldAngle >= p.beamAngle, "The field angle cannot be narrower than the beam angle")
  .refine((p) => (p.zoomMin === undefined) === (p.zoomMax === undefined) && (p.zoomMin === undefined || (p.zoomMin <= p.beamAngle && p.beamAngle <= p.zoomMax!)), "The beam angle must be within the zoom range")
  .refine(p => p.type === "moving head" || !p.authoredDmx?.channels.some(c => c.attribute !== "Dimmer"),
    "Pan and tilt require a moving-head fixture");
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
