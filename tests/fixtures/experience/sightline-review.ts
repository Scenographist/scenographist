import type { SceneObjectInput, SceneOp } from "../../../shared/scene";
import { experienceOp, newExperience } from "../../../shared/lens/experience/saved";

/** The #543 display frame: 3 x 2 x 0.1 m with a 2.0 m opening in take A and 2.2 m in take B. */
export const sightlineBounds = { width: 20, height: 8, depth: 20 };
export const sightlineObject = (id: string, change: Partial<SceneObjectInput>): SceneObjectInput => ({
  id, name: id, parentId: null, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 1, height: 1, depth: 1 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, ...change,
});
export function sightlineFixture(): SceneOp[] {
  const plan = newExperience({ bounds: sightlineBounds }, "experiential");
  plan.routes = [{
    id: "visitor", name: "Visitor route", points: [{ x: 4, z: -3 }, { x: 4, z: 3 }], targetWidthM: 1,
    assumedSpeedMps: null, waypointIds: ["w1", "w2"], segmentIds: ["s1"], zoneIds: [], stopIds: [],
  }];
  return [
    { type: "add", object: sightlineObject("display", { name: "Display wall", kind: "wall", size: { width: 3, height: 2, depth: 0.1 } }) },
    { type: "add", object: sightlineObject("aperture", {
      name: "Viewing window", parentId: "display", kind: "opening", params: { type: "window" },
      size: { width: 2, height: 1.5, depth: 0.1 },
    }) },
    experienceOp(plan),
  ];
}
export const widenAperture: SceneOp = { type: "resize", id: "aperture", size: { width: 2.2, height: 1.5, depth: 0.1 } };
/** Stands across both eyes' view and clear of the visitor route. */
export const barrier: SceneOp = { type: "add", object: sightlineObject("barrier", {
  name: "Temporary barrier", position: { x: 0, y: 1, z: -1 }, size: { width: 4, height: 2, depth: 0.25 },
}) };
