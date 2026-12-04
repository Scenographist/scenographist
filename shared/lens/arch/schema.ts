// Architecture and interiors lens (#18): scene.settings['lens-arch'].
import { z } from "zod";
import { registerSceneSetting, type Scene } from "../../scene";

export const archSettingsSchema = z
  .object({
    units: z.enum(["metric", "imperial"]),
    minRouteWidth: z.number().finite().positive().max(10),
    /** Required free space (metres) in front of furniture, keyed by role. */
    clearances: z.record(z.string().max(100), z.number().finite().min(0).max(10)),
    /** The stored sun setting; the dashboard's Lit stage reads its presence. */
    sun: z
      .object({
        latitude: z.number().finite().min(-90).max(90),
        longitude: z.number().finite().min(-180).max(180),
        utcOffset: z.number().finite().min(-14).max(14),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        time: z.string().regex(/^\d{2}:\d{2}$/),
        label: z.string().max(200),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type ArchSettings = z.infer<typeof archSettingsSchema>;
// Working defaults, documented in docs/lenses.md as an open question on #18:
// 0.90 m route (the example in prompt 12) and free space per furniture role.
export const defaultArchSettings: ArchSettings = {
  units: "metric",
  minRouteWidth: 0.9,
  clearances: { chair: 0.6, table: 0.75, sofa: 0.45, bed: 0.6, desk: 0.9, cabinet: 0.9, default: 0.45 },
  sun: null,
};
registerSceneSetting("lens-arch", archSettingsSchema);
export function archSettings(scene: Pick<Scene, "settings">): ArchSettings {
  const parsed = archSettingsSchema.safeParse(scene.settings["lens-arch"]);
  return parsed.success ? parsed.data : defaultArchSettings;
}
/** North angle in degrees from #7's scene.settings.blockout, 0 until it exists. */
export function northAngle(scene: Pick<Scene, "settings">) {
  const value = (scene.settings.blockout as { northAngle?: unknown } | undefined)?.northAngle;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
