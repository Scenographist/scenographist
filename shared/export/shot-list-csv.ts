/**
 * The film shot list as a table (#563): one row per shot, in list order, for a
 * spreadsheet or an editor. It says what the scene has saved. A value nobody
 * set is blank, and an object that is not in the package is named as missing.
 * IDs come from the scene, so they are guarded like other text: one that starts
 * with =, +, - or @ is written after an apostrophe.
 */
import type { Scene } from "../scene";
import { cameraParamsSchema, filmSettings } from "../lens/film/schema";
import { csv, sourceText, type Cell, type PackSource } from "../lens/experience/packs";

export const SHOT_WRITER = "film-shots" as const;
export const SHOT_CSV = "previs/shot-list.csv" as const;
export const SHOT_HEADER = ["Order", "Shot ID", "Shot", "Size", "Lens (mm)", "Camera height (m)", "Movement", "Camera ID", "Camera",
  "Camera X (m)", "Camera Y (m, up)", "Camera Z (m)", "First frame", "Frames", "Frames per second", "Focus distance (m)", "Focus from",
  "Marks", "LED wall ID", "Framing notes", "Notes", "Source"];
const MISSING = "not in this package";

export const hasShots = (scene: Pick<Scene, "settings">) => filmSettings(scene).shots.length > 0;
export function writeShotCsv(scene: Scene, source: PackSource): string {
  const objects = new Map(scene.objects.map((o) => [o.id, o]));
  return csv(SHOT_HEADER, filmSettings(scene).shots.map((s, i): Cell[] => {
    const found = objects.get(s.cameraId), camera = found?.kind === "camera" ? found : null, params = cameraParamsSchema.safeParse(camera?.params);
    const c = s.continuity, override = c?.focusOverride_m ?? null, range = c?.range, at = camera?.position;
    return [i + 1, s.id, s.number, s.size, s.lens, s.cameraHeight, s.movement || null, s.cameraId, camera ? camera.name : MISSING,
      at?.x ?? null, at?.y ?? null, at?.z ?? null,
      range?.firstFrame ?? null, range?.frameCount ?? null, range ? (range.rate.den === 1 ? range.rate.num : `${range.rate.num}/${range.rate.den}`) : null,
      override ?? (params.success ? params.data.focusDistance : null), override !== null ? "shot" : params.success ? "camera" : null,
      (c?.marks ?? []).map((m) => `${m.role}: ${objects.get(m.objectId)?.name ?? `${m.objectId} (${MISSING})`}`).join("; ") || null,
      c?.ledWallId || null, c?.framingNotes || null, s.notes || null, sourceText(source)];
  }));
}
