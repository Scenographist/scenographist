import { expect, it } from "vitest";
import * as THREE from "three";
import { measureGeometry } from "./geometry-measure";

it("counts indexed, non-indexed, nested and transformed source meshes", () => {
  const root = new THREE.Group(),
    nested = new THREE.Group();
  root.add(nested);
  const a = new THREE.Mesh(new THREE.BoxGeometry()),
    b = new THREE.Mesh(new THREE.BoxGeometry().toNonIndexed());
  nested.rotation.set(0.3, 0.5, 0.7);
  nested.scale.set(-2, 3, 0.5);
  nested.add(a, b);
  expect(measureGeometry(root)).toMatchObject({
    triangles: 24,
    vertices: 60,
    uniqueVertices: 60,
    meshes: 2,
    instances: 2,
    drawCalls: 2,
  });
});
it("counts GPU instances while deduplicating shared geometry buffers", () => {
  const g = new THREE.BoxGeometry(),
    root = new THREE.Group();
  const instances = new THREE.InstancedMesh(
    g,
    new THREE.MeshStandardMaterial(),
    4,
  );
  instances.count = 3;
  root.add(instances, new THREE.Mesh(g));
  expect(measureGeometry(root)).toMatchObject({
    triangles: 48,
    vertices: 96,
    uniqueVertices: 24,
    instances: 4,
    geometryBytes: 840 + 4 * 16 * 4,
  });
  instances.count = 0;
  expect(measureGeometry(root).triangles).toBe(12);
});
it("respects material groups, draw ranges and optional inherited visibility", () => {
  const g = new THREE.BoxGeometry(),
    materials = Array.from({ length: 6 }, () => new THREE.MeshBasicMaterial());
  const root = new THREE.Group();
  root.add(new THREE.Mesh(g, materials));
  expect(measureGeometry(root)).toMatchObject({ triangles: 12, drawCalls: 6 });
  g.setDrawRange(6, 12);
  expect(measureGeometry(root)).toMatchObject({ triangles: 4, drawCalls: 2 });
  root.visible = false;
  expect(measureGeometry(root, true).triangles).toBe(0);
  expect(measureGeometry(root).triangles).toBe(4);
});
it("does not count a shared interleaved array once per attribute", () => {
  const data = new THREE.InterleavedBuffer(new Float32Array(18), 6),
    g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.InterleavedBufferAttribute(data, 3, 0));
  g.setAttribute("normal", new THREE.InterleavedBufferAttribute(data, 3, 3));
  expect(measureGeometry(new THREE.Mesh(g))).toMatchObject({
    triangles: 1,
    vertices: 3,
    geometryBytes: 72,
  });
});
