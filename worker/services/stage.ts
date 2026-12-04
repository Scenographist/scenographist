// #13: a scene's stage is derived from its document, never set by a client.
import type { Env } from "../env";
import type { Scene } from "../../shared/scene";
import { sceneStages, type SceneStage } from "../../shared/schema";
import { hasColumns } from "../lib/schema-probe";

/** Lit: a light or fixture object, or the stored sun setting (#18). */
export function hasLighting(scene: Pick<Scene, "objects" | "settings">) {
  const sun = (scene.settings["lens-arch"] as { sun?: unknown } | undefined)?.sun;
  return (
    scene.objects.some(
      (o) => o.kind === "fixture" || (o.group === "lights" && o.kind !== "lighting_position"),
    ) || (sun !== undefined && sun !== null)
  );
}
/**
 * Brief: no objects. Blockout: objects, none generated. Dressed: at least one
 * object carries an asset. Lit: lighting stored (see hasLighting). Handed
 * off: a handoff package has succeeded. Later facts win; removing a fact moves
 * the stage back (docs/dashboard-and-queue.md records these thresholds).
 */
export function deriveStage(
  scene: Pick<Scene, "objects" | "settings">,
  facts: { handedOff: boolean },
): SceneStage {
  if (facts.handedOff) return "handed_off";
  if (hasLighting(scene)) return "lit";
  if (scene.objects.some((o) => o.asset !== null)) return "dressed";
  if (scene.objects.length) return "blockout";
  return "brief";
}
/** True once #20 has recorded a succeeded package for the scene. */
export async function handoffSucceeded(db: D1Database, sceneId: string) {
  if (!(await hasColumns(db, "export_packages", "scene_id", "status"))) return false;
  const row = await db
    .prepare("SELECT 1 FROM export_packages WHERE scene_id=? AND status='succeeded' LIMIT 1")
    .bind(sceneId)
    .first();
  return !!row;
}
/** Re-derive and store a scene's stage; handoff-packages calls this on success. */
export async function recomputeStage(env: Env, sceneId: string, userId: string) {
  const row = await env.DB.prepare("SELECT graph FROM scenes WHERE id=? AND user_id=?")
    .bind(sceneId, userId)
    .first<{ graph: string }>();
  if (!row) return null;
  const stage = deriveStage(JSON.parse(row.graph) as Scene, {
    handedOff: await handoffSucceeded(env.DB, sceneId),
  });
  await env.DB.prepare("UPDATE scenes SET stage=? WHERE id=? AND user_id=?")
    .bind(stage, sceneId, userId)
    .run();
  return stage;
}
export { sceneStages };
