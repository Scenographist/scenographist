import snapshot from "../publication/frozen-take.json";
import { sceneSchema, type Scene } from "../../../shared/scene";

export function usdLookScene(): Scene {
  const scene = sceneSchema.parse(snapshot.snapshot);
  const [parent, child] = scene.objects;
  parent.id = "frame-a";
  parent.name = "Frame";
  child.id = "frame_a";
  child.name = "Frame";
  child.parentId = parent.id;
  const materials = (scene.settings["parts-materials"] as { materials: { color: string }[] }).materials;
  materials[0].color = "#808080";
  scene.objects = [parent, child, {
    ...parent, id: "fixture-a", name: "Warm key", kind: "fixture",
    params: {
      type: "profile", mode: "Generic", universe: 1, address: 1, channel: 1, colour: "#808080",
      purpose: "Key", positionId: null, offset: 0, focus: { x: 1.5, y: 0, z: -2 }, beamAngle: 26,
    },
  }];
  return scene;
}
