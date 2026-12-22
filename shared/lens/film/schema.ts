// Film lens (#15): camera and LED wall kinds, and scene.settings['lens-film'].
import { z } from "zod";
import {
  registerKind,
  registerSceneRule,
  registerSceneSetting,
  registerSettingAssets,
  type Scene,
  type SceneViolation,
} from "../../scene";

const metres = z.number().finite().positive().max(10000);
export const aspectRatios = ["2.39:1", "1.85:1", "16:9", "4:3"] as const;
export const aspectValue: Record<(typeof aspectRatios)[number], number> = {
  "2.39:1": 2.39,
  "1.85:1": 1.85,
  "16:9": 16 / 9,
  "4:3": 4 / 3,
};
export const cameraParamsSchema = z
  .object({
    sensorFormat: z.string().min(1).max(100),
    sensorWidth: z.number().finite().positive().max(100),
    sensorHeight: z.number().finite().positive().max(100),
    focalLength: z.number().finite().positive().max(2000),
    focusDistance: metres,
    aperture: z.number().finite().positive().max(64),
    aspect: z.enum(aspectRatios),
  })
  .strict();
export type CameraParams = z.infer<typeof cameraParamsSchema>;
export const ledWallParamsSchema = z
  .object({
    radius: metres,
    height: metres,
    arc: z.number().finite().positive().max(360),
  })
  .strict();
export type LedWallParams = z.infer<typeof ledWallParamsSchema>;

// A camera may stand inside a volume or beyond the set footprint (a long lens
// from outside the stage), so it takes part in neither check.
registerKind("camera", {
  params: cameraParamsSchema,
  overlap: false,
  bounds: false,
});
// A curved wall's box encloses the stage it wraps, so pieces standing inside
// the volume would read as overlaps: the wall takes part in the bounds check only.
registerKind("led_wall", {
  params: ledWallParamsSchema,
  overlap: false,
  bounds: true,
});

const vec = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    z: z.number().finite(),
  })
  .strict();
const pose = z.object({ position: vec, rotation: vec }).strict();
export const shotSchema = z
  .object({
    id: z.string().min(1).max(100),
    number: z.number().int().positive().max(9999),
    cameraId: z.string().min(1).max(100),
    size: z.enum(["WS", "MS", "CU"]),
    lens: z.number().finite().positive().max(2000),
    cameraHeight: z.number().finite().min(-100).max(1000),
    movement: z.string().max(200),
    notes: z.string().max(500),
    thumbnail: z.string().max(1024).nullable(),
    continuity: z.object({
      marks: z.array(z.object({ objectId: z.string().min(1).max(100), role: z.enum(["performer", "prop", "eyeline"]) }).strict()).max(32),
      ledWallId: z.string().min(1).max(100).nullable(),
      range: z.object({ firstFrame: z.number().int().nonnegative().max(1_000_000_000), frameCount: z.number().int().positive().max(1_000_000),
        rate: z.object({ num: z.number().int().positive().max(100000), den: z.number().int().positive().max(100000) }).strict() }).strict().nullable(),
      focusOverride_m: metres.nullable(),
      framingNotes: z.string().max(500),
    }).strict().optional(),
    dolly: z
      .object({
        start: pose,
        end: pose,
        path: z.array(vec).max(200),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type Shot = z.infer<typeof shotSchema>;
export const filmSettingsSchema = z
  .object({ shots: z.array(shotSchema).max(300) })
  .strict();
export type FilmSettings = z.infer<typeof filmSettingsSchema>;
registerSceneSetting("lens-film", filmSettingsSchema);
registerSettingAssets("lens-film", (value) =>
  (value as FilmSettings).shots.flatMap((s) =>
    s.thumbnail ? [s.thumbnail] : [],
  ),
);
export function filmSettings(scene: Pick<Scene, "settings">): FilmSettings {
  const parsed = filmSettingsSchema.safeParse(scene.settings["lens-film"]);
  return parsed.success ? parsed.data : { shots: [] };
}
registerSceneRule("lens-film-shot-camera", (scene) => {
  const parsed = filmSettingsSchema.safeParse(scene.settings["lens-film"]);
  if (!parsed.success) return [];
  const cameras = new Set(
    scene.objects.filter((o) => o.kind === "camera").map((o) => o.id),
  );
  const errors: SceneViolation[] = [];
  for (const shot of parsed.data.shots)
    if (!cameras.has(shot.cameraId))
      errors.push({
        code: "invalid-reference",
        message: `Shot ${shot.number} names a camera that does not exist`,
        objectIds: [shot.cameraId],
      });
  const ids = parsed.data.shots.map((s) => s.id);
  if (new Set(ids).size !== ids.length)
    errors.push({ code: "invalid-reference", message: "Duplicate shot ids" });
  return errors;
});
