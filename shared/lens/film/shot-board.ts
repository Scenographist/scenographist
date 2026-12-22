import { canonicalJson, sha256Hex } from "../../export/take-publication";
import type { Scene } from "../../scene";
import { cameraOptics, ledWallCentreColumns } from "./optics";
import { cameraParamsSchema, filmSettings, ledWallParamsSchema } from "./schema";

/** Export-ready continuity snapshot. A mark or camera only changes the shots that reference it. */
export async function shotBoard(scene: Scene) {
  const objects = new Map(scene.objects.map(o => [o.id, o]));
  const shots = await Promise.all(filmSettings(scene).shots.map(async s => {
    const camera = objects.get(s.cameraId), p = cameraParamsSchema.safeParse(camera?.params);
    const intent = s.continuity;
    const marks = (intent?.marks ?? []).map(m => ({ ...m, position_m: objects.get(m.objectId)?.position ?? null }));
    const wall = intent?.ledWallId ? objects.get(intent.ledWallId) : undefined;
    const wp = ledWallParamsSchema.safeParse(wall?.params);
    const optics = camera?.kind === "camera" && p.success ? {
      ...p.data, focalLength: s.lens, focusDistance: intent?.focusOverride_m ?? p.data.focusDistance,
    } : null;
    const coverage = camera && optics && wall?.kind === "led_wall" && wp.success
      ? ledWallCentreColumns(camera, optics, wall, wp.data) : null;
    const basis = {
      camera: camera?.kind === "camera" ? { id: camera.id, name: camera.name, position: camera.position, rotation: camera.rotation } : null,
      optics: optics && { ...optics, gate_mm: cameraOptics(optics).gate }, marks,
      ledWall: wall?.kind === "led_wall" && wp.success ? { id: wall.id, position: wall.position, rotation: wall.rotation, size: wall.size, params: wp.data } : null,
      coverage, framing: s.size, movement: s.movement, dolly: s.dolly, cameraHeight_m: s.cameraHeight, range: intent?.range ?? null, framingNotes: intent?.framingNotes ?? null,
      focusBasis: intent?.focusOverride_m ? "artist_override" : optics ? "authored_camera" : "unresolved",
      proxyFrame: s.thumbnail ? { kind: "authored_thumbnail_reference", reference: s.thumbnail } : null,
    };
    return { id: s.id, number: s.number, ...basis, dependencyDigest: await sha256Hex(canonicalJson(basis)) };
  }));
  return { format: "scenographist.shot-board/1", sceneId: scene.id, revision: scene.revision, shots };
}
