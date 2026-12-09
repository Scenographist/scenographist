/**
 * #145, after #230: cases the first publication tests and the #174 records
 * do not cover. Same-size objects with different materials, nonuniform scale
 * with rotation on all three axes, a proxy marked by provenance alone, a live
 * edit after freeze that swaps materials, and a retry after an interrupted
 * delivery, which must resend the stored bytes and digest. That includes the
 * documented Node/workerd difference, reproduced here byte for byte.
 */
import { describe, expect, it } from "vitest";
import frozen from "../../tests/fixtures/publication/frozen-take.json";
import variants from "../../tests/fixtures/publication/variants.json";
import "../../shared/registrations";
import { sceneSchema, type Scene } from "../../shared/scene";
import {
  receivePublication,
  sha256Hex,
  type Delivery,
  type ReceiverConfig,
  type ReceiverLedger,
} from "../../shared/export/take-publication";
import { PublicationError, publicationPaths, publishFrozenTake } from "../services/export/take-publication";
import { packGlb, readGlbJson } from "../services/export/glb";
import { rotationMatrix } from "../services/export/geometry";

/**
 * What scripts/receiving/publication-fixture.ts writes for frozen-take.json under Node 22
 * (and what docs/take-publication.md quotes): its layout GLB hash and manifest digest.
 */
const NODE_FROZEN_GLB_SHA256 = "861bb7b1a8949374b028b42de164908495d7257152b2783167587dd6054653cf";
const NODE_FROZEN_DIGEST = "45d40fdc8bd1cdc8387983a043775b002e17742e29bfed879a80ebefe6879808";
/** The two values where Node's Math.pow differs from workerd's for this fixture, by one ulp each. */
const NODE_OAK_GREEN = 0.16202937563911096;
const NODE_STEEL_BLUE = 0.3813260114325301;

const parse = (f: { snapshot: unknown }) => sceneSchema.parse(f.snapshot);
const receiver = (projectId: string): ReceiverConfig => ({ endpoint: "editor-local-mock", projectId, frame: "z-up-right" });

function live(f: typeof variants): Scene {
  const scene = structuredClone(parse(f));
  scene.revision = f.liveAfterFreeze.revision;
  const patches = f.liveAfterFreeze.objectPatches as Record<string, Partial<Scene["objects"][number]>>;
  scene.objects = scene.objects.map((o) => ({ ...o, ...(patches[o.id] ?? {}) }));
  return scene;
}

/** The JSON and BIN chunks of a GLB the export writer produced. */
function glbChunks(glb: Uint8Array) {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLength = view.getUint32(12, true);
  const binStart = 20 + jsonLength;
  return { json: readGlbJson(glb), bin: glb.slice(binStart + 8, binStart + 8 + view.getUint32(binStart, true)) };
}

describe("variants: twin objects, three-axis rotation, provenance-only proxy", () => {
  it("keeps same-size chairs apart by id, each bound to its own material", async () => {
    const { publication, files } = await publishFrozenTake(variants.take, parse(variants));
    const gltf = readGlbJson(files["engine/scene.glb"]);
    const node = (id: string) => gltf.nodes.find((n: { extras: { id: string } }) => n.extras.id === id);
    const [a, b] = [node("obj_chair_a"), node("obj_chair_b")];
    // Same name, size and rotation: only the id and the material tell them apart.
    expect(a.name).toBe(b.name);
    expect(a.scale).toEqual(b.scale);
    expect(a.rotation).toEqual(b.rotation);
    expect(gltf.materials[gltf.meshes[a.mesh].primitives[0].material].extras.materialId).toBe("mat_oak");
    expect(gltf.materials[gltf.meshes[b.mesh].primitives[0].material].extras.materialId).toBe("mat_steel");
    expect(publication.manifest.objects.filter((o) => o.name === "Chair").map((o) => [o.id, o.materialId])).toEqual([
      ["obj_chair_a", "mat_oak"],
      ["obj_chair_b", "mat_steel"],
    ]);
  });

  it("hands off nonuniform scale with an X, Y and Z rotation as the same transform in Z up", async () => {
    const { publication, files } = await publishFrozenTake(variants.take, parse(variants));
    const result = await receivePublication({ ...publication, files }, receiver(variants.snapshot.projectId), new Map());
    if (result.status === "refused") throw new Error(result.error);
    const panel = result.handoff.steps.find((s) => s.objectId === "obj_panel")!;
    expect(panel.scale).toEqual({ x: 0.4, y: 0.08, z: 2.2 });
    expect(panel.location).toEqual({ x: 0, y: 3, z: 1.6 });
    // Each local axis, scaled, lands where the Y-up object's axis lands after (x, y, z) -> (x, -z, y).
    const toZ = ([x, y, z]: number[]) => [x, -z, y];
    const R = rotationMatrix({ x: 20, y: -35, z: 50 });
    const Rz = rotationMatrix(panel.rotationXyzDeg);
    const yUpAxes = [[0.4, 0, 0], [0, 2.2, 0], [0, 0, 0.08]].map((v) => R.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]));
    const zUpAxes = [[0.4, 0, 0], [0, 0, 2.2], [0, -0.08, 0]].map((v) => Rz.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]));
    yUpAxes.forEach((v, i) => toZ(v).forEach((c, j) => expect(zUpAxes[i][j]).toBeCloseTo(c, 9)));
  });

  it("blocks a proxy that has no asset, only visual-only provenance", async () => {
    const { publication, files } = await publishFrozenTake(variants.take, parse(variants));
    const scan = publication.manifest.objects.find((o) => o.id === "obj_scan")!;
    expect(scan).toMatchObject({ fidelity: "visual_only", assetRef: null, materialId: null });
    const result = await receivePublication({ ...publication, files }, receiver(variants.snapshot.projectId), new Map());
    if (result.status === "refused") throw new Error(result.error);
    expect(result.handoff.steps.find((s) => s.objectId === "obj_scan")?.action).toBe("place_proxy");
    expect(result.handoff.blocked.map((b) => b.objectId)).toEqual(["obj_scan"]);
  });

  it("keeps the frozen bindings when the live scene swaps the twins' materials", async () => {
    const original = await publishFrozenTake(variants.take, parse(variants));
    // Publishing the edited live scene as this take is refused.
    await expect(publishFrozenTake(variants.take, live(variants))).rejects.toBeInstanceOf(PublicationError);
    // Freezing it as a new take is a different publication, with the swap and the turn in it.
    const next = await publishFrozenTake({ ...variants.take, id: "take_synthetic_variants_6", number: 6, sceneRevision: 24 }, live(variants));
    expect(next.publication.publicationId).not.toBe(original.publication.publicationId);
    const binding = (p: typeof original) => Object.fromEntries(p.publication.manifest.objects.map((o) => [o.id, o.materialId]));
    expect(binding(original)).toMatchObject({ obj_chair_a: "mat_oak", obj_chair_b: "mat_steel" });
    expect(binding(next)).toMatchObject({ obj_chair_a: "mat_steel", obj_chair_b: "mat_oak" });
    // Same size and material set, so only bindings by id could show the swap.
    expect(next.publication.manifest.materials).toEqual(original.publication.manifest.materials);
  });
});

describe("retry after an interrupted delivery", () => {
  it("re-seals stored bytes without rendering, to the stored digest", async () => {
    const stored = await publishFrozenTake(frozen.take, parse(frozen));
    const again = await publishFrozenTake(frozen.take, parse(frozen), stored.files);
    expect(again.publication.digest).toBe(stored.publication.digest);
    expect(publicationPaths(parse(frozen))).toEqual(["engine/scene.glb", "materials.json"]);
    // A partial store is not a publication.
    await expect(publishFrozenTake(frozen.take, parse(frozen), { "engine/scene.glb": stored.files["engine/scene.glb"] })).rejects.toThrow(
      /Stored files are engine\/scene\.glb; this take publishes engine\/scene\.glb, materials\.json/,
    );
  });

  it("refuses the interrupted part, then accepts the stored retry once", async () => {
    const stored = await publishFrozenTake(frozen.take, parse(frozen));
    const ledger: ReceiverLedger = new Map();
    const config = receiver(frozen.snapshot.projectId);
    const interrupted: Delivery = { ...stored.publication, files: { "engine/scene.glb": stored.files["engine/scene.glb"] } };
    expect(await receivePublication(interrupted, config, ledger)).toMatchObject({ status: "refused", error: "missing_file", details: ["materials.json"] });
    // A transfer cut short inside the GLB.
    const truncated: Delivery = { ...stored.publication, files: { ...stored.files, "engine/scene.glb": stored.files["engine/scene.glb"].slice(0, 1024) } };
    expect(await receivePublication(truncated, config, ledger)).toMatchObject({ status: "refused", error: "file_hash_mismatch" });
    expect(ledger.size).toBe(0);
    const retry = await receivePublication({ ...stored.publication, files: stored.files }, config, ledger);
    expect(retry).toMatchObject({ status: "proposed", publicationId: stored.publication.publicationId });
    expect(retry).not.toHaveProperty("sameTakeAs");
    const repeat = await receivePublication({ ...stored.publication, files: stored.files }, config, ledger);
    expect(repeat.status).toBe("unchanged");
  });

  it("reproduces the Node bytes exactly, refuses them under the stored manifest, and names the earlier publication if re-sealed", async () => {
    const stored = await publishFrozenTake(frozen.take, parse(frozen));
    const glb = stored.files["engine/scene.glb"];
    const { json, bin } = glbChunks(glb);
    const factor = (id: string) =>
      json.materials.find((m: { extras?: { materialId?: string } }) => m.extras?.materialId === id).pbrMetallicRoughness.baseColorFactor;
    // workerd's Math.pow gives 0.162029375639111 and 0.38132601143253014; Node's differ by one ulp.
    for (const [id, channel, value] of [["mat_oak", 1, NODE_OAK_GREEN], ["mat_steel", 2, NODE_STEEL_BLUE]] as const) {
      expect(factor(id)[channel]).not.toBe(value);
      expect(Math.abs(factor(id)[channel] - value)).toBeLessThan(1e-15);
      factor(id)[channel] = value;
    }
    const nodeGlb = packGlb(json, bin);
    expect(await sha256Hex(nodeGlb)).toBe(NODE_FROZEN_GLB_SHA256);
    // Sealing those bytes as stored gives exactly the digest the Node script prints.
    const nodeFiles = { ...stored.files, "engine/scene.glb": nodeGlb };
    const reSealed = await publishFrozenTake(frozen.take, parse(frozen), nodeFiles);
    expect(reSealed.publication.digest).toBe(NODE_FROZEN_DIGEST);
    expect(reSealed.publication.digest).not.toBe(stored.publication.digest);

    const ledger: ReceiverLedger = new Map();
    const config = receiver(frozen.snapshot.projectId);
    await receivePublication({ ...stored.publication, files: stored.files }, config, ledger);
    // A retry that re-renders elsewhere but keeps the stored manifest is refused.
    expect(await receivePublication({ ...stored.publication, files: nodeFiles }, config, ledger)).toMatchObject({
      status: "refused",
      error: "file_hash_mismatch",
      details: ["engine/scene.glb"],
    });
    // A retry that re-renders and re-seals is a second publication of the same take: flagged.
    const second = await receivePublication({ ...reSealed.publication, files: nodeFiles }, config, ledger);
    expect(second).toMatchObject({ status: "proposed", sameTakeAs: stored.publication.publicationId });
    if (second.status === "refused") return;
    const first = await receivePublication({ ...stored.publication, files: stored.files }, config, ledger);
    if (first.status === "refused") throw new Error(first.error);
    // Same placements: the difference is one ulp of a preview colour, not a transform or binding.
    expect(second.handoff.steps).toEqual(first.handoff.steps);
  });
});
