import type { Scene } from "../../../shared/scene";
import { drawnObjects } from "./geometry";

export const ENGINE_TARGETS = ["ue5", "unity6", "godot4"] as const;
export type EngineTarget = (typeof ENGINE_TARGETS)[number];

const profiles = {
  godot4: {
    application: "Godot 4", importer: "Editor glTF importer", collisionSetting: "Keep node type suffixes enabled for collision.glb.",
    destination: { units: "metres", upAxis: "Y", handedness: "right" },
  },
  unity6: {
    application: "Unity 6", importer: "glTFast", collisionSetting: "Bind the separate collision shapes as MeshColliders through the manifest.",
    destination: { units: "metres", upAxis: "Y", handedness: "left" },
  },
  ue5: {
    application: "Unreal Engine 5", importer: "Interchange glTF importer", collisionSetting: "Bind the separate UCX-labelled resources using the manifest. Automatic binding across separate files is unverified.",
    destination: { units: "centimetres", upAxis: "Z", handedness: "left" },
  },
} as const;

export function engineProfile(target: EngineTarget, collision: boolean, version = 1) {
  return {
    id: target, version, ...profiles[target],
    sourceFrame: { units: "metres", upAxis: "Y", handedness: "right" },
    collision: collision ? "separate_resource" : "absent",
    qualification: "requires_exact_receiver_receipt",
    unsupported: ["automatic LOD attachment", "spawn and navigation build", "audio cue binding", "baked provider material overrides", "verified photometry"],
  };
}

/** Every identifier ends with an exporter-controlled suffix, regardless of the source label or ID. */
export function visualNames(scene: Scene) {
  const ids = drawnObjects(scene).map(o => o.id).sort();
  const names = new Map<string, string>(), used = new Set<string>();
  for (const id of ids) {
    const base = id.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 48);
    let sequence = 1, name = `scn_${base}_render`;
    while (used.has(name)) name = `scn_${base}_${++sequence}_render`;
    used.add(name);
    names.set(id, name);
  }
  return names;
}
