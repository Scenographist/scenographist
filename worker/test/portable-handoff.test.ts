import { expect, it } from "vitest";
import { approvePortable, portableFiles } from "../../tests/fixtures/exports/portable-handoff";
import { packageDependencies, verifyPortableHandoff } from "../../shared/export/portable-handoff";

const enc = (s: string) => new TextEncoder().encode(s);

it("walks nested USD, GLB and editorial Dependencies in the approved relative inventory", async () => {
  const files = portableFiles(), { approval, digest } = await approvePortable(files);
  const receipt = await verifyPortableHandoff(approval, digest, files);
  expect(receipt).toMatchObject({ inventoryDigest: digest, result: "offline_dependencies_verified", receiver: "unexecuted",
    productionApproval: "unverified", qualification: { revision: 7, publicationSequence: 3 } });
  expect(receipt.edges).toContainEqual({ from: "usd/layers/layout.usda", to: "usd/layers/look.usda" });
  expect(receipt.edges).toContainEqual({ from: "engine/main.glb", to: "resources/b/albedo.png" });
  expect(approval.files.filter(f => f.path.endsWith("/albedo.png")).map(f => f.sha256)[0])
    .not.toBe(approval.files.find(f => f.path === "resources/b/albedo.png")!.sha256);
});

it("holds same-length substitution and unapproved metadata", async () => {
  const files = portableFiles(), { approval, digest } = await approvePortable(files);
  const altered = files.get("edit/grade.cube")!.slice(); altered[0] ^= 1;
  files.set("edit/grade.cube", altered);
  await expect(verifyPortableHandoff(approval, digest, files)).rejects.toThrow("file digest mismatch");
  await expect(verifyPortableHandoff({ ...approval, qualification: { ...approval.qualification, purpose: "Fabrication" } }, digest, files))
    .rejects.toThrow("Untrusted portable inventory");
});

it("holds missing LUTs, opaque USD, oversize textures and unscoped paths", async () => {
  async function error(change: (assets: Map<string, Uint8Array>) => void, pattern: string, roots?: string[]) {
    const files = portableFiles(); change(files);
    const { approval, digest } = await approvePortable(files, roots);
    await expect(verifyPortableHandoff(approval, digest, files)).rejects.toThrow(pattern);
  }
  await error(files => { files.delete("edit/grade.cube"); }, "missing required dependency");
  await error(files => { files.set("usd/layers/look.usda", enc('#usda 1.0\n( subLayers = [@https://example.invalid/a.usda@] )')); }, "unscoped");
  await error(files => { files.set("usd/layers/look.usda", enc('#usda 1.0\n( subLayers = [@../../../../a.usda@] )')); }, "unsafe");
  await error(files => { files.set("usd/layers/look.usda", enc('#usda 1.0\n( subLayers = [@./layout.usda@] )')); }, "cycle");
  await error(files => { files.set("usd/opaque.usdc", enc("PXR-USDC")); }, "unsupported dependency format", ["usd/opaque.usdc"]);
  await error(files => { new DataView(files.get("resources/a/albedo.png")!.buffer).setUint32(16, 1000000); }, "decoded size budget");
  await error(files => { files.set("resources/A/albedo.png", files.get("resources/a/albedo.png")!); }, "ambiguous inventory");
});

it("lists what one exported file needs, and leaves a source mesh label out", () => {
  const files = portableFiles();
  expect(packageDependencies("usd/layers/layout.usda", files.get("usd/layers/layout.usda")!)).toContain("usd/layers/look.usda");
  expect(packageDependencies("engine/main.glb", files.get("engine/main.glb")!)).toContain("resources/b/albedo.png");
  const box = (line: string) => enc(`#usda 1.0\ndef Cube "Box"\n{\n    ${line}\n}\n`);
  expect(packageDependencies("usd/a.usda", box("custom asset scenographist:sourceMesh = @../models/chair.glb@"))).toEqual([]);
  expect(packageDependencies("usd/a.usda", box("asset inputs:file = @../textures/a.png@"))).toEqual(["textures/a.png"]);
  expect(() => packageDependencies("usd/a.usda", box("asset inputs:file = @../../a.png@"))).toThrow("unsafe");
  const plain = files.get("engine/main.glb")!, extra = new Uint8Array(plain.length + 12);
  extra.set(plain); new DataView(extra.buffer).setUint32(8, extra.length, true);
  new DataView(extra.buffer).setUint32(plain.length, 4, true); new DataView(extra.buffer).setUint32(plain.length + 4, 0x58585858, true);
  expect(packageDependencies("engine/main.glb", extra)).toEqual(packageDependencies("engine/main.glb", plain));
  expect(packageDependencies("notes.pdf", enc("%PDF"))).toEqual([]);
});
