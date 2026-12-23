import rigs from "./rigs.json";
import type { Scene } from "../../../shared/scene";

export function sparseStageScenes() {
  return rigs.map((raw, i) => {
    const scene = structuredClone(raw.scene) as Scene;
    const movable = scene.objects.find(o => o.kind === "fixture" && o.params.type === "moving head");
    if (movable) {
      Object.assign(movable.params, {
        mode: "Sparse Pan/Tilt 16bit", universe: 7, address: 501,
        authoredDmx: { channels: [
          { attribute: "Pan", break: 1, offsets: [1, 2] },
          { attribute: "Tilt", break: 1, offsets: [9, 10] },
          { attribute: "Dimmer", break: 2, offsets: [1] },
        ], additionalBreaks: [{ break: 2, universe: 8, address: 23 + i }] },
      });
    }
    return { id: raw.id, scene };
  });
}
