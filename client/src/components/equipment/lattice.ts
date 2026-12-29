// Truss tubes (#1151) as one instanced mesh, so a long truss is still one draw.
import * as THREE from "three";
import type { Segment } from "@shared/equipment/rigging";

export function lattice(tubes: Segment[], radius: number) {
  const mesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(radius, radius, 1, 6), new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.6, metalness: 0.3 }), tubes.length);
  const up = new THREE.Vector3(0, 1, 0), turn = new THREE.Quaternion(), place = new THREE.Matrix4();
  tubes.forEach(([a, b], i) => {
    const from = new THREE.Vector3(a.x, a.y, a.z), to = new THREE.Vector3(b.x, b.y, b.z), along = to.clone().sub(from), length = along.length();
    turn.setFromUnitVectors(up, along.normalize());
    mesh.setMatrixAt(i, place.compose(from.add(to).multiplyScalar(0.5), turn, new THREE.Vector3(1, length, 1)));
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  return mesh;
}
