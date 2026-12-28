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

it("sizes an embedded picture by its content, whatever its label says (#560)", () => {
  const png = (width: number) => {
    const bytes = new Uint8Array(36), view = new DataView(bytes.buffer);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    view.setUint32(8, 13); view.setUint32(12, 0x49484452); view.setUint32(16, width); view.setUint32(20, width);
    return bytes;
  };
  const glb = (picture: Uint8Array, mimeType?: string) => {
    let json = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength: picture.length }], bufferViews: [{ buffer: 0, byteLength: picture.length }], images: [{ bufferView: 0, mimeType }] });
    json += " ".repeat((4 - json.length % 4) % 4);
    const out = new Uint8Array(28 + json.length + picture.length), view = new DataView(out.buffer);
    [0x46546c67, 2, out.length, json.length, 0x4e4f534a].forEach((v, i) => view.setUint32(i * 4, v, true));
    out.set(enc(json), 20); view.setUint32(20 + json.length, picture.length, true); view.setUint32(24 + json.length, 0x004e4942, true);
    out.set(picture, 28 + json.length);
    return out;
  };
  for (const label of ["image/png", "image/jpeg", "image/webp", "image/x-unknown", undefined]) {
    expect(packageDependencies("a.glb", glb(png(1024), label)), label).toEqual([]);
    expect(() => packageDependencies("a.glb", glb(png(9000), label)), label).toThrow("size budget exceeded");
  }
  expect(() => packageDependencies("a.glb", glb(new Uint8Array(36), "image/png"))).toThrow("invalid texture header");
});
