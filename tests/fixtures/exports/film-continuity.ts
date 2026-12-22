import { sceneSchema, type Scene } from "../../../shared/scene";
import { ledWallExtent } from "../../../shared/lens/film/optics";
import fixture from "./default-scene.json";

export const cameraParams = { sensorFormat: "Synthetic", sensorWidth: 36, sensorHeight: 24,
  focalLength: 50, focusDistance: 0.5, aperture: 4, aspect: "16:9" as const };
export function filmContinuityScene(): Scene {
  const s = sceneSchema.parse(fixture);
  const base = s.objects[0];
  const panel = { radius: 8, arc: 39, height: 6 };
  const extent = ledWallExtent(panel);
  s.objects = ["Cam", "Cam", "Cam_2"].map((name, i) => ({
    ...base, id: "cam-" + i, name, kind: "camera", position: { x: 0, y: 3, z: 0 },
    rotation: { x: 0, y: 0, z: 0 }, params: cameraParams,
  }));
  s.objects.push({ ...base, id: "wall-coverage", kind: "led_wall", params: panel,
    position: { x: 0, y: 3, z: (extent.zMin + extent.zMax) / 2 }, rotation: { x: 0, y: 0, z: 0 },
    size: { width: 6, depth: 1, height: 6 } });
  s.objects.push({ ...base, id: "mark-a", position: { x: 0, y: 0.5, z: -2 } });
  s.settings["lens-film"] = { shots: [0, 1].map(i => ({
    id: "shot-" + i, number: i + 1, cameraId: "cam-" + i, size: "MS", lens: 50, cameraHeight: 3,
    movement: "locked off", notes: "", thumbnail: null, dolly: null,
    continuity: { marks: i ? [] : [{ objectId: "mark-a", role: "performer" }], ledWallId: "wall-coverage",
      range: { firstFrame: 1 + i * 48, frameCount: 48, rate: { num: 24, den: 1 } }, focusOverride_m: i ? null : 1.25,
      framingNotes: "Pinned blocking" },
  })) };
  return s;
}
