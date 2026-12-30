import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import * as THREE from "three";
import "@shared/registrations";
import type { SceneObject } from "@shared/scene";
import { placeEquipment } from "@shared/equipment/catalogue";
import { inspectorSection } from "@/components/studio/mode-panels";
import { sceneOverlays } from "@/components/studio/renderers";
import { base, obj } from "@/components/lens/lens-test-utils";
import "./renderers";

afterEach(cleanup);
const piece = (key: string, id: string, over: Partial<SceneObject> = {}): SceneObject => ({ ...placeEquipment(base("stage"), key, id), provenance: "exact", ...over });
/** Lens at z = 6 facing the screen's front at z = 0: a 4 by 2.25 m image. */
const projector = (id: string, x = 0) => piece("projector", id, { position: { x, y: 3, z: 6.3 }, rotation: { x: 0, y: 180, z: 0 } });
const screenAt = (projection: string) => piece("projection-screen", "s", { size: { width: 4, height: 2.25, depth: 0.02 }, position: { x: 0, y: 3, z: -0.01 }, params: { version: 1, type: "screen", projection } });
const draw = (...objects: SceneObject[]) => sceneOverlays.get("projected-light")!(base("stage", objects));
const meshes = (o: THREE.Object3D | null) => (o?.children ?? []) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[];

it("draws the image on the screen, the right way round and just clear of it", () => {
  const [mesh] = meshes(draw(projector("p"), screenAt("front"))), at = mesh.geometry.getAttribute("position"), uv = mesh.geometry.getAttribute("uv");
  mesh.geometry.computeBoundingBox();
  const { min, max } = mesh.geometry.boundingBox!;
  expect(max.x - min.x).toBeCloseTo(4, 2);
  expect(max.y - min.y).toBeCloseTo(2.25, 2);
  expect(min.z).toBeGreaterThan(0.003);
  expect(max.z).toBeLessThan(0.005);
  // The audience, looking along -Z, sees the image's left at -X and its foot below.
  for (let i = 0; i < at.count; i++) {
    expect(uv.getX(i)).toBeCloseTo(at.getX(i) / 4 + 0.5, 2);
    expect(uv.getY(i)).toBeCloseTo((at.getY(i) - 1.875) / 2.25, 2);
  }
});
it("shows a rear projection on both faces, and overlapping images as separate, adding light", () => {
  const [mesh] = meshes(draw(projector("p"), screenAt("both"))), z = Array.from(mesh.geometry.getAttribute("position").array).filter((_, i) => i % 3 === 2);
  expect(Math.max(...z)).toBeGreaterThan(0);
  expect(Math.min(...z)).toBeLessThan(-0.02);
  const two = meshes(draw(projector("p"), projector("q", 1), screenAt("front")));
  expect(two.map((m) => m.userData.projectorId)).toEqual(["p", "q"]);
  expect(two.every((m) => m.material.blending === THREE.AdditiveBlending)).toBe(true);
});
it("leaves a hole where something stands in the beam, and draws nothing without a visible projector", () => {
  const block = obj({ id: "b", kind: "box", size: { width: 0.5, height: 0.5, depth: 0.5 }, position: { x: 0, y: 3, z: 3 } });
  const [mesh] = meshes(draw(projector("p"), screenAt("front"), block)), at = mesh.geometry.getAttribute("position");
  for (let i = 0; i < at.count; i++) if (at.getZ(i) < 0.01) expect(Math.abs(at.getX(i)) > 0.45 || Math.abs(at.getY(i) - 3) > 0.45).toBe(true);
  expect(draw(screenAt("front"))).toBeNull();
  expect(draw({ ...projector("p"), visible: false }, screenAt("front"))).toBeNull();
});
it("labels the projector's and the screen's figures as estimates", () => {
  const s = base("stage", [projector("p"), screenAt("front")]), section = (i: number) => { const Section = inspectorSection(s.objects[i].kind)!; return render(<Section scene={s} object={s.objects[i]} onEdit={() => {}} disabled={false} />); };
  section(0);
  expect(screen.getByText("100% of the image lands here, 0% misses").previousSibling!.textContent).toMatch(/estimate/);
  expect(screen.getByText("Unknown until lumens are set")).toBeTruthy();
  expect(screen.getByText(/Estimates from straight rays/)).toBeTruthy();
  cleanup();
  section(1);
  expect(screen.getByText("Covered by an image, estimate")).toBeTruthy();
});
