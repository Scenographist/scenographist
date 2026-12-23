import * as THREE from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";

/** Preserve glTF indices on clones; names are neither unique nor stable. */
export function tagPartReferences(gltf: GLTF) {
  gltf.scene.traverse((node) => {
    const ref = gltf.parser?.associations.get(node);
    if (ref?.nodes !== undefined) node.userData.gltfNode = ref.nodes;
    if (ref?.meshes !== undefined) node.userData.gltfMesh = ref.meshes;
  });
}
export function matchesPart(
  mesh: THREE.Object3D,
  reference: number | string | null,
) {
  if (typeof reference === "number")
    return mesh.userData.gltfMesh === reference;
  if (typeof reference !== "string" || !/^node:\d+$/.test(reference))
    return false;
  const index = Number(reference.slice(5));
  for (let node: THREE.Object3D | null = mesh; node; node = node.parent)
    if (node.userData.gltfNode !== undefined)
      return node.userData.gltfNode === index;
  return false;
}
/** A glTF mesh node may also parent other mesh nodes. Keep its transform. */
function removeMeshGeometry(node: THREE.Object3D) {
  if (!node.parent) return;
  const frame = new THREE.Group();
  frame.copy(node, false);
  for (const child of [...node.children]) frame.add(child);
  node.parent.add(frame);
  node.removeFromParent();
  node.visible = false;
}
/** Mutates only a mounted clone. Geometry/materials remain owned by its cache. */
export function retainPart(
  model: THREE.Object3D,
  reference: number | string | null,
) {
  const remove: THREE.Object3D[] = [];
  let found = false;
  model.traverse((node) => {
    if ((node as THREE.Mesh).isMesh) {
      if (matchesPart(node, reference)) found = true;
      else remove.push(node);
    }
  });
  for (const node of remove) removeMeshGeometry(node);
  if (!found)
    throw new Error(
      "Part mesh reference is no longer present; split the object again",
    );
}
export function hideAssignedParts(
  model: THREE.Object3D,
  references: (number | string | null)[],
) {
  const assigned: THREE.Object3D[] = [];
  model.traverse((node) => {
    if ((node as THREE.Mesh).isMesh && references.some((ref) => matchesPart(node, ref))) assigned.push(node);
  });
  assigned.forEach(removeMeshGeometry);
}
