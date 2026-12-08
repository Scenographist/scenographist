import * as THREE from "three";
import { expect, it } from "vitest";
import {
  matchesPart,
  retainPart,
  hideAssignedParts,
  tagPartReferences,
} from "./part-mesh";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import cases from "../../../../tests/fixtures/parts/cases.json";
it("distinguishes repeated mesh instances and keeps their world transforms and materials", () => {
  const root = new THREE.Group(),
    group = new THREE.Group();
  group.position.set(3, 2, 1);
  root.add(group);
  const material = new THREE.MeshStandardMaterial(),
    a = new THREE.Mesh(new THREE.BoxGeometry(), material),
    b = a.clone();
  group.add(a, b);
  a.position.x = -2;
  b.position.x = 2;
  tagPartReferences({
    scene: root,
    parser: {
      associations: new Map([
        [a, { nodes: 4, meshes: 0 }],
        [b, { nodes: 5, meshes: 0 }],
      ]),
    },
  } as unknown as GLTF);
  const clone = root.clone(true);
  retainPart(clone, "node:5");
  const meshes: THREE.Mesh[] = [];
  clone.traverse((n) => {
    if ((n as THREE.Mesh).isMesh) meshes.push(n as THREE.Mesh);
  });
  expect(meshes).toHaveLength(1);
  expect(meshes[0].material).toBe(material);
  clone.updateMatrixWorld(true);
  expect(meshes[0].getWorldPosition(new THREE.Vector3()).toArray()).toEqual([
    5, 2, 1,
  ]);
  expect(matchesPart(meshes[0], 0)).toBe(true);
  expect(matchesPart(meshes[0], "node:4")).toBe(false);
  hideAssignedParts(root, ["node:4"]);
  expect(a.visible).toBe(false);
  expect(b.visible).toBe(true);
  expect(() => retainPart(root.clone(true), "node:999")).toThrow(
    /no longer present/,
  );
});

it("matches independent Three bounds and material assignments across the transformed fixture corpus", async () => {
  const { readFile } = await import("node:fs/promises");
  const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
  const { glbJson, glbParts } = await import("@shared/glb-parts");
  for (let index = 0; index < cases.length; index++) {
    const bytes = await readFile(
      `${process.cwd()}/tests/fixtures/parts/case-${index}.glb`,
    );
    const data = new ArrayBuffer(bytes.length);
    new Uint8Array(data).set(bytes);
    const parsed = await new GLTFLoader().parseAsync(data, "");
    tagPartReferences(parsed);
    for (const part of glbParts(glbJson(bytes))) {
      const clone = parsed.scene.clone(true);
      retainPart(clone, `node:${part.nodeIndex}`);
      const materials: string[] = [];
      clone.traverse(node => {
        if (!(node as THREE.Mesh).isMesh) return;
        const material = (node as THREE.Mesh).material;
        for (const value of Array.isArray(material) ? material : [material]) materials.push(value.name);
      });
      expect(materials.sort()).toEqual(part.meshIndex === 0 ? ["Red"] : ["Blue", "Red"]);
      const box = new THREE.Box3().setFromObject(clone);
      box.min
        .toArray()
        .forEach((v, i) => expect(v).toBeCloseTo(part.min[i], 6));
      box.max
        .toArray()
        .forEach((v, i) => expect(v).toBeCloseTo(part.max[i], 6));
    }
  }
});
