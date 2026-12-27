import * as THREE from "three";
import type { Scene, SceneObject } from "@shared/scene";
/** Renderer registry by object kind. Kinds without a renderer draw nothing. */
export const objectRenderers = new Map<
  string,
  (object: SceneObject) => THREE.Object3D
>([
  [
    "box",
    (o) =>
      new THREE.Mesh(
        new THREE.BoxGeometry(o.size.width, o.size.height, o.size.depth),
        new THREE.MeshStandardMaterial({ color: 0x717875, roughness: 0.85 }),
      ),
  ],
]);
/** Things drawn from several objects at once, such as light from a projector. Not selectable. */
export const sceneOverlays = new Map<string, (scene: Scene) => THREE.Object3D | null>();
