import { expect, it } from "vitest";
import cases from "../../tests/fixtures/parts/cases.json";
import invalidCases from "../../tests/fixtures/parts/invalid-cases.json";
import { glbJson, glbParts } from "../../shared/glb-parts";
import { splitOps } from "../../shared/parts-split";
import { primitive } from "./scene-fixtures";
import type { SceneObject } from "../../shared/scene";
function binary(doc: unknown) {
  const text = JSON.stringify(doc),
    data = new TextEncoder().encode(
      text + " ".repeat((4 - (text.length % 4)) % 4),
    ),
    bytes = new Uint8Array(20 + data.length),
    v = new DataView(bytes.buffer);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, bytes.length, true);
  v.setUint32(12, data.length, true);
  v.setUint32(16, 0x4e4f534a, true);
  bytes.set(data, 20);
  return bytes;
}
it.each(invalidCases)("rejects the entire mixed result: $name", ({ document }) => {
  expect(() => glbParts(glbJson(binary(document)))).toThrow(/finite|TRS/i);
});

it("retains explicit repeated-name identities after node reordering into a new asset", () => {
  const document = structuredClone(cases[4].document);
  const before = glbParts(glbJson(binary(document)));
  const owner = { ...primitive("box", "owner"), asset: "original.glb", provenance: "visual only" } as SceneObject;
  const existing = before.map((part, i) => ({
    ...primitive("part", `kept-${i}`, { parentId: owner.id, name: `Owner label ${i}` }),
    params: { name: "Panel", sourcePath: part.sourcePath, sourceNodeIndex: part.nodeIndex, meshRef: `node:${part.nodeIndex}`, source: "automatic", hidden: i === 0, confidence: null, materialId: `material-${i}` },
    provenance: "visual only",
  })) as SceneObject[];
  [document.nodes[2], document.nodes[3]] = [document.nodes[3], document.nodes[2]];
  const after = glbParts(glbJson(binary(document)));
  const ops = splitOps([owner, ...existing], owner, after, "new.glb", i => `new-${i}`);
  expect(ops.filter(op => op.type === "add")).toHaveLength(0);
  const updates = ops.filter(op => op.type === "set params");
  expect(updates.map(op => "id" in op && op.id)).toEqual(["kept-1", "kept-0"]);
  for (const [i, op] of updates.entries()) if (op.type === "set params") {
    expect(op.params).toMatchObject({ materialId: `material-${1 - i}`, hidden: i === 1, meshRef: `node:${i + 2}` });
  }
});
it("keeps repeated mesh instances distinct and preserves identified repeated-name IDs/materials", () => {
  const parts = glbParts(glbJson(binary(cases[0].document)));
  expect(parts.filter((p) => p.name === "Panel")).toHaveLength(2);
  expect(new Set(parts.map((p) => p.nodeIndex)).size).toBe(parts.length);
  const object = {
    ...primitive("box", "root"),
    provenance: "visual only",
  } as SceneObject;
  const old = parts
    .filter((p) => p.name === "Panel")
    .map(
      (p, i) =>
        ({
          ...primitive("part", `old-${i}`, { parentId: "root" }),
          params: {
            name: "Panel",
            sourcePath: p.sourcePath,
            meshRef: null,
            source: "manual",
            confidence: null,
            hidden: i === 0,
            materialId: `material-${i}`,
          },
          provenance: "visual only",
        }) as SceneObject,
    );
  const ops = splitOps(
    [object, ...old],
    object,
    parts,
    "segmented.glb",
    (i) => `new-${i}`,
  );
  const updates = ops.filter((o) => o.type === "set params");
  expect(updates).toHaveLength(2);
  expect(updates.map((o) => "id" in o && o.id)).toEqual(["old-0", "old-1"]);
  updates.forEach((o, i) => {
    if (o.type === "set params")
      expect(o.params).toMatchObject({
        materialId: `material-${i}`,
        hidden: i === 0,
      });
  });
});
it("refuses bad envelopes, external resources, transforms, accessors and cyclic hierarchy", () => {
  const good = binary(cases[0].document),
    bad = good.slice();
  new DataView(bad.buffer).setUint32(8, bad.length + 4, true);
  expect(() => glbJson(bad)).toThrow();
  expect(() => glbJson(good.subarray(0, good.length - 1))).toThrow();
  for (const mutate of [
    (d: any) => {
      d.nodes[0].children = [999];
    },
    (d: any) => {
      d.nodes[0].children = [0];
    },
    (d: any) => {
      d.nodes[0].rotation = [0, 0, 0, 0];
    },
    (d: any) => {
      d.nodes[0].scale = [1, null, 1];
    },
    (d: any) => {
      d.accessors[0].min = [10, 0, 0];
    },
    (d: any) => {
      delete d.accessors[0].max;
    },
    (d: any) => {
      d.buffers[0].uri = "https://unexpected.example/geometry.bin";
    },
  ]) {
    const d = structuredClone(cases[0].document);
    mutate(d);
    expect(() => glbParts(glbJson(binary(d)))).toThrow();
  }
});

it("keeps mesh hierarchy and clears nested stale references on regeneration", async () => {
  const { objectParts, partOwner, partVisible } =
    await import("../../shared/part-tree");
  const { applyOps } = await import("../../shared/scene");
  const parts = glbParts(glbJson(binary(cases[3].document)));
  expect(parts[1].parentNodeIndex).toBe(parts[0].nodeIndex);
  const object = {
    ...primitive("box", "root"),
    asset: "old.glb",
    provenance: "visual only",
  } as SceneObject;
  const ops = splitOps(
    [object],
    object,
    parts,
    "new.glb",
    (i) => `nested-${i}`,
  );
  const added = ops
    .filter((o) => o.type === "add")
    .map((o) =>
      o.type === "add"
        ? ({ ...o.object, provenance: "visual only" } as SceneObject)
        : null,
    )
    .filter(Boolean) as SceneObject[];
  expect(added[1].parentId).toBe(added[0].id);
  expect(partOwner([object, ...added], added[1])?.id).toBe("root");
  expect(objectParts([object, ...added], "root")).toHaveLength(2);
  const hidden = structuredClone(added);
  hidden[0].params = { ...hidden[0].params, hidden: true };
  expect(partVisible([object, ...hidden], hidden[1])).toBe(false);
  const scene = { objects: [object, ...added] } as any;
  const regenerated = applyOps(scene, [
    { type: "set asset", id: "root", asset: "replacement.glb" },
  ]);
  expect(
    regenerated.objects
      .filter((o) => o.kind === "part")
      .every((o) => o.params.meshRef === null),
  ).toBe(true);
});
