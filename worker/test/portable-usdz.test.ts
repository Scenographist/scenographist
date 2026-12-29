// USDZ traversal in the offline handoff check (#560). nested-usdz.ts was written by OpenUSD
// (scripts/receiving/check_usdz.py); the others are altered copies of it.
import { expect, it } from "vitest";
import { approvePortable, portableFiles } from "../../tests/fixtures/exports/portable-handoff";
import { packageDependencies, verifyPortableHandoff } from "../../shared/export/portable-handoff";
import { usdzMembers } from "../../shared/export/usdz";
import { crc32 } from "../lib/zip";
import nested from "../../tests/fixtures/exports/nested-usdz";

const original = Uint8Array.from(atob(nested), (c) => c.charCodeAt(0));
const enc = (s: string) => new TextEncoder().encode(s);
/** A minimal USDZ writer, so a test can break one rule at a time. */
function usdz(files: [string, Uint8Array | string][], { method = 0, align = 64 } = {}) {
  const parts: number[] = [], directory: number[] = [];
  const n = (to: number[], size: number, value: number) => { for (let i = 0; i < size; i++) to.push((value >>> (8 * i)) & 255); };
  for (const [name, content] of files) {
    const data = typeof content === "string" ? enc(content) : content, raw = enc(name), at = parts.length;
    const pad = (align - ((at + 30 + raw.length) % align)) % align, extra = pad && pad < 4 ? pad + align : pad;
    const shared = (to: number[], extraLength: number) => {
      n(to, 2, 20); n(to, 2, 0); n(to, 2, method); n(to, 4, 0); n(to, 4, crc32(data)); n(to, 4, data.length); n(to, 4, data.length); n(to, 2, raw.length); n(to, 2, extraLength);
    };
    n(parts, 4, 0x04034b50); shared(parts, extra); parts.push(...raw);
    if (extra) { n(parts, 2, 0x1986); n(parts, 2, extra - 4); for (let i = 4; i < extra; i++) parts.push(0); }
    for (let i = 0; i < data.length; i++) parts.push(data[i]);
    n(directory, 4, 0x02014b50); n(directory, 2, 20); shared(directory, 0); n(directory, 2, 0); n(directory, 2, 0); n(directory, 2, 0); n(directory, 4, 0); n(directory, 4, at); directory.push(...raw);
  }
  const start = parts.length;
  parts.push(...directory);
  n(parts, 4, 0x06054b50); n(parts, 4, 0); n(parts, 2, files.length); n(parts, 2, files.length); n(parts, 4, directory.length); n(parts, 4, start); n(parts, 2, 0);
  return Uint8Array.from(parts);
}
const check = async (package_: Uint8Array) => {
  const files = portableFiles();
  files.set("ar/scene.usdz", package_);
  const { approval, digest } = await approvePortable(files, ["engine/main.glb", "usd/scene.usda", "edit/sources.json", "ar/scene.usdz"]);
  return verifyPortableHandoff(approval, digest, files);
};
const png = Array.from(usdzMembers(original)).find(([name]) => name.endsWith(".png"))![1];
const layer = (body = "") => `#usda 1.0\n(\n${body}\n)\n`;

it("follows layers and same-named textures inside a package OpenUSD wrote", async () => {
  expect([...usdzMembers(original).keys()].sort()).toEqual(["a/albedo.png", "b/albedo.png", "look.usda", "scene.usda"]);
  const { edges } = await check(original);
  for (const edge of [["scene.usda", "look.usda"], ["look.usda", "a/albedo.png"], ["look.usda", "b/albedo.png"]])
    expect(edges).toContainEqual({ from: `ar/scene.usdz[${edge[0]}]`, to: `ar/scene.usdz[${edge[1]}]` });
});

it("accepts this file's own writer, so each refusal below is for its stated reason", async () => {
  await expect(check(usdz([["scene.usda", layer("subLayers = [@./look.usda@]")], ["look.usda", layer("asset a = @./a.png@")], ["a.png", png]]))).resolves.toMatchObject({ receiver: "unexecuted" });
});

it.each<[string, Uint8Array]>([
  ["ar/scene.usdz[a.png]: missing required dependency", usdz([["scene.usda", layer("asset a = @./a.png@")]])],
  ["ar/scene.usdz[extra.png]: unreachable USDZ member", usdz([["scene.usda", layer()], ["extra.png", png]])],
  ["unsupported or unscoped dependency path", usdz([["scene.usda", layer("asset a = @https://example.invalid/a.png@")]])],
  ["unsafe dependency path", usdz([["scene.usda", layer("asset a = @../usd/scene.usda@")]])],
  ["dependency depth or cycle", usdz([["scene.usda", layer("subLayers = [@./look.usda@]")], ["look.usda", layer("subLayers = [@./scene.usda@]")]])],
  ["binary USD layer cannot be checked here", usdz([["scene.usdc", "PXR-USDC"]])],
  ["the first USDZ member is not a USD layer", usdz([["a.png", png], ["scene.usda", layer("asset a = @./a.png@")]])],
  // OpenUSD 26.11 wrote this line and reports ./clip.###.usda as unresolved.
  ["ar/scene.usdz[scene.usda]: value clip template cannot be checked here", usdz([["scene.usda", `${layer()}def "R" (\n    clips = {\n        dictionary default = {\n            string templateAssetPath = "./clip.###.usda"\n        }\n    }\n)\n{\n}\n`]])],
  ["unsupported dependency format", usdz([["scene.usda", layer("asset a = @./b.usdz@")], ["b.usdz", original]])],
  ["compressed USDZ member", usdz([["scene.usda", layer()]], { method: 8 })],
  ["not aligned to 64 bytes", usdz([["scene.usda", layer()]], { align: 1 })],
  ["ambiguous USDZ member", usdz([["scene.usda", layer()], ["Scene.usda", layer()]])],
  ["decoded size budget", usdz([["scene.usda", layer("asset a = @./a.png@")], ["a.png", (() => { const big = png.slice(); new DataView(big.buffer).setUint32(16, 1e6); return big; })()]])],
])("holds a package: %s", async (reason, bytes) => { await expect(check(bytes)).rejects.toThrow(reason); });

it("holds any package whose bytes or headers were altered", () => {
  const flipped: number[] = [];
  // Every header byte that a reader could act on, and a sample of the contents.
  for (let i = 0; i < original.length; i++) {
    const copy = original.slice();
    copy[i] ^= 0x20;
    try { if ([...usdzMembers(copy).keys()].join() === [...usdzMembers(original).keys()].join()) flipped.push(i); } catch { /* held */ }
  }
  // Only fields with no effect on what is read may change unnoticed: versions, times, attributes and padding.
  const inert = new Set<number>(), view = new DataView(original.buffer), end = original.length - 22;
  for (let e = view.getUint32(end + 16, true); e < end;) {
    const at = view.getUint32(e + 42, true), name = view.getUint16(at + 26, true);
    for (const [from, to] of [[4, 6], [10, 14]]) for (let k = from; k < to; k++) inert.add(at + k);
    for (let k = 0; k < view.getUint16(at + 28, true); k++) inert.add(at + 30 + name + k);
    for (const [from, to] of [[4, 8], [12, 16], [34, 42]]) for (let k = from; k < to; k++) inert.add(e + k);
    for (let k = 0; k < view.getUint16(e + 30, true); k++) inert.add(e + 46 + view.getUint16(e + 28, true) + k);
    e += 46 + view.getUint16(e + 28, true) + view.getUint16(e + 30, true) + view.getUint16(e + 32, true);
  }
  expect(flipped.filter((i) => !inert.has(i))).toEqual([]);
  expect(() => usdzMembers(original.slice(0, -1))).toThrow("invalid USDZ");
});

it("stops an export whose USDZ copy names a file it does not hold", () => {
  const needs = (...files: [string, Uint8Array | string][]) => () => packageDependencies("models/chair.usdz", usdz(files));
  expect(packageDependencies("models/chair.usdz", original)).toEqual([]);
  expect(needs(["scene.usda", layer("asset a = @./wood.png@")])).toThrow("models/chair.usdz[scene.usda]: it needs ./wood.png, which is not in this USDZ");
  expect(needs(["scene.usda", layer("asset a = @../wood.png@")])).toThrow("unsafe");
  expect(needs(["scene.usda", layer("asset a = @https://example.invalid/wood.png@")])).toThrow("unscoped");
  expect(needs(["scene.usd", layer("asset a = @./wood.png@")])).toThrow("not in this USDZ");
  expect(needs(["scene.usda", layer("asset a = @0/wood.png@")], ["0/wood.png", png])).not.toThrow();
  expect(needs(["scene.usda", layer("asset a = @./wood.<UDIM>.png@")], ["wood.1001.png", png])).not.toThrow();
  expect(needs(["scene.usda", layer("asset a = @./wood.<UDIM>.png@")])).toThrow("not in this USDZ");
});

it("passes on a USDZ it cannot follow, which the package names as unchecked", () => {
  expect(packageDependencies("models/chair.usdz", usdz([["scene.usdc", "PXR-USDC"]]))).toEqual([]);
  expect(packageDependencies("models/chair.usdz", usdz([["scene.usda", layer("asset a = @./wood.png@")]], { align: 1 }))).toEqual([]);
  expect(packageDependencies("models/chair.usdz", new Uint8Array(20))).toEqual([]);
});

it("reads a layer in time that grows with its size, alone and inside a USDZ", () => {
  const MB = 1024 * 1024, label = "asset scenographist:sourceMesh";
  const hard: Record<string, string> = {
    "blank lines": "\n".repeat(MB), "blank Windows lines": "\r\n".repeat(MB / 2), "lines of spaces": " \n".repeat(MB / 2), "one long gap": `${" ".repeat(MB)}def`,
    "a gap after a label": `${label} = @../a.glb@${" ".repeat(MB)}`, "a gap inside a label": `${label}${" ".repeat(MB)}def`, "labels without a value": `${label}\n`.repeat(MB / 32),
  };
  for (const [name, body] of Object.entries(hard)) for (const [file, bytes] of [["a.usda", enc(`#usda 1.0\n${body}\n`)], ["a.usdz", usdz([["a.usda", `#usda 1.0\n${body}\n`]])]] as const) {
    const start = performance.now();
    expect(packageDependencies(file, bytes)).toEqual([]);
    // It takes a few hundredths of a second. Reading each blank line again from every other took minutes.
    expect(performance.now() - start, `${name} in ${file}`).toBeLessThan(2000);
  }
});

it("reads past a very long text value", () => {
  const long = "a".repeat(24 * 1024 * 1024);
  for (const quote of ['"', "'"]) expect(packageDependencies("a.usda", enc(`#usda 1.0\nstring note = ${quote}${long}\\${quote} @no.png@${quote}\nasset a = @yes.png@\n`))).toEqual(["yes.png"]);
});
