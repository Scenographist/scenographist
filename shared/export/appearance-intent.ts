import { linearColor, surfaceMaterial } from "../materials";
import { fixtureParamsSchema } from "../lens/stage/schema";
import { fixtureOnBar } from "../lens/stage/sightlines";
import type { Scene, SceneObject } from "../scene";

export const textureTransfers = {
  baseColor: "srgb", emissive: "srgb", normal: "linear_data",
  roughness: "linear_data", metallic: "linear_data", occlusion: "linear_data",
} as const;

export function materialIntent(scene: Scene, object: SceneObject) {
  const m = surfaceMaterial(scene, object);
  if (!m) return null;
  return { id: m.id, baseColor_srgb: m.color, baseColor_linear: linearColor(m.color), roughness: m.roughness, metalness: m.metalness,
    scope: object.asset ? "layout_proxy_only" : "layout_pbr_preview" };
}

export function fixtureIntent(scene: Scene, objects: SceneObject[]) {
  const bars = new Map(scene.objects.filter(o => o.kind === "lighting_position").map(o => [o.id, o]));
  return objects.flatMap(o => {
    if (o.kind !== "fixture") return [];
    const result = fixtureParamsSchema.safeParse(o.params);
    if (!result.success) return [{ id: o.id, status: "unsupported_fixture" }];
    const p = result.data, bar = p.positionId ? bars.get(p.positionId) : undefined;
    return [{
      id: o.id, position_m: bar ? fixtureOnBar(bar, p.offset) : o.position, focus_m: p.focus,
      beamAngle_deg: p.beamAngle, color_srgb: p.colour, color_linear: linearColor(p.colour),
      intensity_cd: null, status: "authored_preview_intent", emittedLight: false,
    }];
  });
}

/** The analytic model for a punctual source on a normally incident surface, before any display transform. */
export function normalIncidenceLux(candela: number, distanceM: number) {
  if (!Number.isFinite(candela) || candela < 0 || !Number.isFinite(distanceM) || distanceM <= 0) {
    throw new RangeError("Expected nonnegative finite intensity and positive finite distance");
  }
  const result = candela / distanceM / distanceM;
  if (!Number.isFinite(result)) throw new RangeError("Illuminance exceeds the numeric range");
  return result;
}
