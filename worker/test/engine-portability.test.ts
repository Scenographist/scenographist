import { expect, it } from "vitest";
import { normalIncidenceLux, textureTransfers } from "../../shared/export/appearance-intent";
import { sceneSchema } from "../../shared/scene";
import fixture from "../../tests/fixtures/publication/frozen-take.json";
import { readGlbJson, writeLayoutGlb } from "../services/export/glb";
import { contributor, type ExportContext } from "../services/export/registry";
import "../services/export/contributors";

it("exports separate stable node and display identities, logical nesting and per-instance look intent", async () => {
  const scene = sceneSchema.parse(fixture.snapshot);
  const [frame, child] = scene.objects;
  frame.name = "Frame";
  child.name = "Frame";
  child.parentId = frame.id;
  scene.objects[2].name = "Wall-noimp";
  scene.objects[2].asset = null;
  scene.objects[2].provenance = "exact";
  scene.objects.push({ ...child, id: "unsafe-colonly", name: "Plinth-colonly" });
  const material = (scene.settings["parts-materials"] as { materials: { color: string }[] }).materials[0];
  material.color = "#808080";
  const gltf = readGlbJson(writeLayoutGlb(scene, true));
  expect(gltf.nodes.slice(0, 4).every((n: { name: string }) => n.name.endsWith("_render"))).toBe(true);
  expect(new Set(gltf.nodes.map((n: { name: string }) => n.name)).size).toBe(5);
  expect(gltf.nodes[1]).toMatchObject({ translation: [child.position.x, child.position.y, child.position.z],
    extras: { id: child.id, parentId: frame.id, displayName: "Frame" } });
  expect(gltf.nodes[4]).toMatchObject({ children: [0, 1, 3], extras: { occurrenceGroupFor: frame.id } });
  expect(gltf.scenes[0].nodes).toEqual([4, 2]);
  expect(gltf.meshes[gltf.nodes[0].mesh].primitives[0].attributes.POSITION)
    .toBe(gltf.meshes[gltf.nodes[1].mesh].primitives[0].attributes.POSITION);
  expect(gltf.nodes[0].mesh).not.toBe(gltf.nodes[1].mesh);
  const profileWriter = contributor("engine-manifest")!;
  const ctx = { scene, options: { target: "unity6", collision: false, engineWriterProfile: 1 },
    env: { DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } } } as unknown as ExportContext;
  const manifest = JSON.parse(String(await profileWriter.write("engine/manifest.json", scene, await profileWriter.load!(ctx), ctx)));
  expect(manifest.profile).toMatchObject({ id: "unity6", version: 1, collision: "absent", qualification: "requires_exact_receiver_receipt" });
  expect(manifest.collision).toBeNull();
  expect(manifest.note).toContain("no collision resource");
  expect(manifest.objects[0].materialIntent.baseColor_linear[0]).toBeCloseTo(0.2158605, 6);
  expect(manifest.objects[0].renderNode).toBe(gltf.nodes[0].name);
  expect(manifest.objects[1].materialIntent.id).toBe("mat_steel");
  expect(manifest.appearance).toMatchObject({ ocioConfigDigest: null, displayTransform: null });
});

it("records encoded versus linear data and checks the normal-incidence photometry oracle", () => {
  expect(textureTransfers).toMatchObject({ baseColor: "srgb", normal: "linear_data", roughness: "linear_data" });
  expect(128 / 255).toBeCloseTo(0.5019608, 7);
  expect([1, 2, 4].map(distance => normalIncidenceLux(200, distance))).toEqual([200, 50, 12.5]);
  expect(() => normalIncidenceLux(200, 0)).toThrow();
});
