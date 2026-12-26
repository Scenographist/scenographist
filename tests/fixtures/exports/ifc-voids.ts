import type { Scene, SceneObject } from "../../../shared/scene";
import { ifcSiteScene } from "./ifc-site";

/** Walls turned, drawn along Z and doubly cut, beside openings that cannot be cut (#566). */
export function ifcVoidScene(): Scene {
  const scene = ifcSiteScene();
  const [wall, door] = scene.objects;
  scene.id = "synthetic-voids";
  scene.title = "Synthetic wall voids";
  scene.bounds = { width: 40, depth: 40, height: 6 };
  const turn = 35 * Math.PI / 180;
  const make = (base: SceneObject, id: string, over: Partial<SceneObject>): SceneObject => ({ ...structuredClone(base), id, name: id, ...over });
  const along = (d: number, y: number) => ({ x: 8 + d * Math.cos(turn), y, z: 3 - d * Math.sin(turn) });
  scene.objects = [
    wall, door,
    make(wall, "plain", { position: { x: 0, y: 1.5, z: -6 } }),
    // Turned 35 degrees: a door, and a window drawn a quarter turn from its wall.
    make(wall, "turned", { position: { x: 8, y: 1.5, z: 3 }, rotation: { x: 0, y: 35, z: 0 } }),
    make(door, "turned-door", { parentId: "turned", position: along(-1.5, 1.05), rotation: { x: 0, y: 35, z: 0 }, size: { width: 0.9, depth: 0.3, height: 2.1 } }),
    make(door, "turned-window", { parentId: "turned", params: { type: "window" }, position: along(1.2, 1.6), rotation: { x: 0, y: 125, z: 0 }, size: { width: 0.4, depth: 1.4, height: 1.1 } }),
    // Drawn along Z, so its thickness is its width.
    make(wall, "along-z", { position: { x: -8, y: 1.5, z: 0 }, size: { width: 0.2, depth: 5, height: 3 } }),
    make(door, "z-door", { parentId: "along-z", position: { x: -8, y: 1.05, z: 0.7 }, size: { width: 0.2, depth: 1, height: 2.1 } }),
    // One good opening and one that stops inside the wall.
    make(wall, "part-cut", { position: { x: 0, y: 1.5, z: 8 } }),
    make(door, "good-door", { parentId: "part-cut", position: { x: -1.5, y: 1.05, z: 8 }, size: { width: 1, depth: 0.3, height: 2.1 } }),
    make(door, "niche", { parentId: "part-cut", position: { x: 1.5, y: 1.05, z: 8 }, size: { width: 1, depth: 0.1, height: 2.1 } }),
    make(door, "loose", { parentId: null, position: { x: 12, y: 1.05, z: -8 }, size: { width: 1, depth: 0.3, height: 2.1 } }),
    make(wall, "made", { name: "made", provenance: "visual only", position: { x: 0, y: 1.5, z: -12 } }),
  ];
  return scene;
}
/** What the file must hold, stated by hand rather than taken from the writer. */
export const voidExpectations = {
  voids: { "door-opening": "wall", "turned-door": "turned", "turned-window": "turned", "z-door": "along-z", "good-door": "part-cut" },
  walls: ["wall", "plain", "turned", "along-z", "part-cut"],
  proxies: ["niche", "loose", "made"],
  labelledProxyWalls: ["part-cut"],
};
