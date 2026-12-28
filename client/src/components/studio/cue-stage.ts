/**
 * Shows what cues do on the drawn objects (#1224), and puts everything back.
 * It touches only the roots the viewport made: where they are, whether they
 * are in sight, and how bright their lamps are.
 */
import * as THREE from "three";
import type { SceneObject } from "@shared/scene";
import type { ObjectCueState } from "@shared/playback/scene-state";

/** A lamp's body, or a bar with no lamps drawn on it, shows its level itself. */
const GLOW = 0xffe2b0;
type Lit = { node: THREE.Light; intensity: number } | { node: THREE.MeshStandardMaterial; intensity: number; emissive: number };

/** Call the result before each frame; the same map again costs nothing. */
export function cueStage(roots: ReadonlyMap<string, THREE.Object3D>, objects: readonly SceneObject[]) {
  const byId = new Map(objects.map((o) => [o.id, o])), lit = new Map<string, Lit[]>();
  let shown: ReadonlyMap<string, ObjectCueState> | null = null;
  const lampsOf = (id: string, root: THREE.Object3D) => {
    const known = lit.get(id);
    if (known) return known;
    const found: Lit[] = [];
    root.traverse((node) => {
      if ((node as THREE.Light).isLight) found.push({ node: node as THREE.Light, intensity: (node as THREE.Light).intensity });
      const material = (node as THREE.Mesh).material;
      // A loaded model shares its materials with its other copies.
      if (!node.userData.cachedAsset && material instanceof THREE.MeshStandardMaterial) found.push({ node: material, intensity: material.emissiveIntensity, emissive: material.emissive.getHex() });
    });
    lit.set(id, found);
    return found;
  };
  const show = (id: string, state: ObjectCueState | undefined) => {
    const root = roots.get(id), object = byId.get(id);
    if (!root || !object) return;
    const { position, rotation, visible } = state ?? object;
    root.visible = visible;
    root.position.set(position.x, position.y, position.z);
    root.rotation.set(THREE.MathUtils.degToRad(rotation.x), THREE.MathUtils.degToRad(rotation.y), THREE.MathUtils.degToRad(rotation.z), "ZYX");
    if (state?.level === undefined && !lit.has(id)) return;
    for (const lamp of lampsOf(id, root)) {
      // A stage light sets its own strength every frame (fixture-light.ts), so it is told the level.
      if (lamp.node.userData.stage) { lamp.node.userData.stage.cue = state?.level; continue; }
      if (!("emissive" in lamp)) { lamp.node.intensity = lamp.intensity * (state?.level ?? 1); continue; }
      // What already shines, such as an LED wall, keeps its own colour.
      const own = state?.level === undefined || lamp.emissive !== 0;
      lamp.node.emissive.setHex(own ? lamp.emissive : GLOW);
      lamp.node.emissiveIntensity = own ? lamp.intensity * (state?.level ?? 1) : state!.level!;
    }
  };
  return (next: ReadonlyMap<string, ObjectCueState> | null) => {
    if (next === shown) return;
    for (const id of Array.from(shown?.keys() ?? [])) if (!next?.has(id)) show(id, undefined);
    next?.forEach((state, id) => show(id, state));
    shown = next;
  };
}
