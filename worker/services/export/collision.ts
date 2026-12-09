/**
 * Engine collision meshes (#20) from the Games lens collider module
 * (shared/lens/games/collision.ts, #17): one node per collider, a unit box or
 * a unit wedge rising along local +Z, scaled to the collider's size in metres.
 * Node names carry Unreal's UCX_ prefix; Godot and Unity read the extras.
 */
import type { Scene } from "../../../shared/scene";
import { colliders, type Collider } from "../../../shared/lens/games/collision";
import { packGlb } from "./glb";
import { quaternion, rotationMatrix, type Vec3 } from "./geometry";
import type { Fidelity } from "./registry";

type Face = Vec3[];
const B: Face[] = [
  [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]],
  [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]],
  [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]],
  [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]],
  [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]],
  [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]],
];
// Zero height at local -Z, full height at +Z.
const W: Face[] = [
  [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]],
  [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]],
  [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, 0.5], [0.5, 0.5, 0.5]],
  [[0.5, -0.5, -0.5], [0.5, 0.5, 0.5], [0.5, -0.5, 0.5]],
  [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5]],
];

function triangles(faces: Face[]) {
  const pts: number[] = [];
  for (const f of faces) for (let i = 1; i + 1 < f.length; i++) pts.push(...f[0], ...f[i], ...f[i + 1]);
  return new Float32Array(pts);
}

/**
 * The colliders an engine package declares. A world (#12) is a visual-only
 * splat whose footprint box is not level geometry; its own collider mesh is
 * not part of this file, so it gets no UCX_ node (the manifest lists none).
 */
export const exportColliders = (scene: Scene): Collider[] => colliders(scene.objects.filter((o) => o.kind !== "world"));

export function collisionFidelity(scene: Scene): Fidelity {
  return exportColliders(scene).some((c) => c.visualOnly) ? "visual_only" : "exact";
}

export const colliderName = (c: Pick<Collider, "objectId">) => `UCX_${c.objectId.replace(/[^A-Za-z0-9_]/g, "_")}`;

export function writeCollisionGlb(scene: Scene): Uint8Array {
  const box = triangles(B),
    wedge = triangles(W);
  const bin = new Uint8Array(box.byteLength + wedge.byteLength);
  bin.set(new Uint8Array(box.buffer), 0);
  bin.set(new Uint8Array(wedge.buffer), box.byteLength);
  const list = exportColliders(scene);
  const gltf = {
    asset: { version: "2.0", generator: "Scenographist handoff export (collision)" },
    extras: { units: "metres", upAxis: "Y", sceneId: scene.id, revision: scene.revision, fidelity: collisionFidelity(scene) },
    scene: 0,
    scenes: [{ name: `${scene.title} collision`, nodes: list.map((_, i) => i) }],
    nodes: list.map((c) => ({
      name: colliderName(c),
      mesh: c.shape === "wedge" ? 1 : 0,
      translation: [c.position.x, c.position.y, c.position.z],
      rotation: quaternion(rotationMatrix({ x: c.rotation.x, y: c.rotation.y, z: c.rotation.z })),
      scale: [c.size.width, c.size.height, c.size.depth],
      extras: { objectId: c.objectId, shape: c.shape, collision: true, visualOnly: c.visualOnly },
    })),
    meshes: [
      { name: "collision box", primitives: [{ attributes: { POSITION: 0 } }] },
      { name: "collision wedge", primitives: [{ attributes: { POSITION: 1 } }] },
    ],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: box.byteLength, target: 34962 },
      { buffer: 0, byteOffset: box.byteLength, byteLength: wedge.byteLength, target: 34962 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: box.length / 3, type: "VEC3", min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: wedge.length / 3, type: "VEC3", min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
    ],
  };
  return packGlb(gltf, bin);
}
