import { canonicalJson, sha256Hex } from "../../../shared/export/take-publication";
import type { PortableApproval } from "../../../shared/export/portable-handoff";
import { packGlb } from "../../../worker/services/export/glb";

const pngData = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoYGAAAAGEAIH5/mWIAAAAAElFTkSuQmCC";
const encoded = (value: string) => new TextEncoder().encode(value);
const stage = (parts: string) => '#usda 1.0\n(\n defaultPrim = "Scene"\n metersPerUnit = 1\n upAxis = "Y"\n' + parts;

export function portableFiles() {
  const png = Uint8Array.from(atob(pngData), c => c.charCodeAt(0));
  const map = new Map<string, Uint8Array>([
    ["engine/main.glb", packGlb({ asset: { version: "2.0" }, images: [{ uri: "../resources/a/albedo.png" }, { uri: "../resources/b/albedo.png" }] }, new Uint8Array())],
    ["usd/scene.usda", encoded(stage(' subLayers = [@./layers/layout.usda@]\n)\ndef Xform "Scene" {}\n'))],
    ["usd/layers/layout.usda", encoded(stage(' subLayers = [@./look.usda@]\n)\ndef Xform "Scene" {}\n'))],
    ["usd/layers/look.usda", encoded(stage(')\n# @ignore-comment@\ndef Xform "Scene" {\n custom string note = "@ignore-string@"\n custom asset left = @../../resources/a/albedo.png@\n custom asset right = @../../resources/b/albedo.png@\n}\n'))],
    ["resources/a/albedo.png", png],
    ["resources/b/albedo.png", Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgaGAAAAEEAIFw9selAAAAAElFTkSuQmCC"), c => c.charCodeAt(0))],
    ["edit/sources.json", encoded(JSON.stringify({ format: "scenographist.editorial-dependencies/1",
      resources: [{ role: "lut", path: "./grade.cube" }] }))],
    ["edit/grade.cube", encoded("LUT_1D_SIZE 2\n0 0 0\n1 1 1\n")],
  ]);
  return map;
}

export async function approvePortable(files: ReadonlyMap<string, Uint8Array>, roots = ["engine/main.glb", "usd/scene.usda", "edit/sources.json"]) {
  const approval: PortableApproval = {
    qualification: { recipient: "Synthetic studio", purpose: "Game blockout review", receiverBuild: null,
      profile: "godot4-v1", takeDigest: "a".repeat(64), revision: 7, publicationSequence: 3,
      settingsDigest: "b".repeat(64), rightsDigest: "c".repeat(64) },
    roots,
    files: await Promise.all(Array.from(files, async ([path, bytes]) => ({ path, bytes: bytes.length, sha256: await sha256Hex(bytes), writer: "portable-fixture-v1" }))),
  };
  return { approval, digest: await sha256Hex(canonicalJson(approval)) };
}
