import { sceneSchema } from "../../../shared/scene";
import type { IfcSite } from "../../../worker/services/export/ifc-site";
import original from "./default-scene.json";

export const site: IfcSite = { crs: "Synthetic projected survey", east_m: 500000, north_m: 4500000,
  elevation_m: 110, rotation_deg: 30, scale: 1.0002 };

export function ifcSiteScene() {
  const scene = sceneSchema.parse(original);
  scene.id = "synthetic-mirror";
  scene.revision = 8;
  const base = scene.objects[0];
  scene.objects = [
    { ...base, id: "wall", name: "West wall", kind: "wall", parentId: null, provenance: "exact", asset: null,
      position: { x: 0, y: 1.5, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 6, depth: 0.3, height: 3 } },
    { ...base, id: "door-opening", name: "Public opening", kind: "opening", parentId: "wall", provenance: "exact", asset: null,
      params: { type: "door" }, position: { x: 1, y: 1.1, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 1.2, depth: 0.32, height: 2.2 } },
  ];
  return scene;
}
