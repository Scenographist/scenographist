// Games lens (#17): scene.settings['lens-games'].
import { z } from "zod";
import {
  registerSceneSetting,
  registerSettingAssets,
  type Scene,
} from "../../scene";

const metres = z.number().finite().positive().max(100);
export const platformTargets = ["mobile", "console", "PC"] as const;
export const gamesSettingsSchema = z
  .object({
    capsuleHeight: metres,
    capsuleRadius: metres,
    stepHeight: metres,
    jumpHeight: metres,
    jumpDistance: metres,
    minDoorWidth: metres,
    minDoorHeight: metres,
    eyeHeight: metres,
    runSpeed: z.number().finite().positive().max(100),
    slopeLimit: z.number().finite().positive().max(89),
    target: z.enum(platformTargets),
    kitGrid: metres,
    kitSnap: z.boolean(),
    /** LOD keys per object id, LOD1 first. LOD0 is the object's own asset. */
    lods: z.record(z.string().max(100), z.array(z.string().max(1024)).max(3)),
    /** Exact source file used to generate each set. Legacy sets are unverified. */
    lodSources: z.record(z.string().max(100), z.string().max(1024)).default({}),
  })
  .strict();
export type GamesSettings = z.infer<typeof gamesSettingsSchema>;
// Prompt 11 values; run speed and slope limit are this build's defaults
// (docs/lenses.md), pending the open question on #17.
export const defaultGamesSettings: GamesSettings = {
  capsuleHeight: 1.8,
  capsuleRadius: 0.35,
  stepHeight: 0.45,
  jumpHeight: 1.2,
  jumpDistance: 3.5,
  minDoorWidth: 1.0,
  minDoorHeight: 2.1,
  eyeHeight: 1.65,
  runSpeed: 6,
  slopeLimit: 45,
  target: "PC",
  kitGrid: 4,
  kitSnap: false,
  lods: {},
  lodSources: {},
};
registerSceneSetting("lens-games", gamesSettingsSchema);
registerSettingAssets("lens-games", (value) => [
  ...Object.values((value as GamesSettings).lods).flat(),
  ...Object.values((value as GamesSettings).lodSources ?? {}),
]);
export function gamesSettings(scene: Pick<Scene, "settings">): GamesSettings {
  const parsed = gamesSettingsSchema.safeParse(scene.settings["lens-games"]);
  return parsed.success ? parsed.data : defaultGamesSettings;
}
/** Unbound or stale LODs remain in history but cannot be previewed/exported. */
export function verifiedLodKeys(
  settings: GamesSettings,
  object: { id: string; asset?: string | null },
): string[] {
  return object.asset && settings.lodSources[object.id] === object.asset
    ? (settings.lods[object.id] ?? [])
    : [];
}
/**
 * Per-platform budgets. The brief names the targets but gives no numbers;
 * these are this build's working defaults, listed in docs/lenses.md as an
 * open question on #17, not as engine or platform-holder limits.
 */
export const platformBudgets: Record<
  GamesSettings["target"],
  { triangles: number; materials: number; textureMB: number; drawCalls: number }
> = {
  mobile: { triangles: 300_000, materials: 50, textureMB: 256, drawCalls: 150 },
  console: {
    triangles: 5_000_000,
    materials: 400,
    textureMB: 2048,
    drawCalls: 2000,
  },
  PC: {
    triangles: 10_000_000,
    materials: 800,
    textureMB: 4096,
    drawCalls: 4000,
  },
};
