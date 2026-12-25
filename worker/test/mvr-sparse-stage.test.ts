import { expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { generalSceneDescription, inspectRig, mvrPatchCsv, occupiedPatch, patchProblems, rigMvr } from "../../shared/export/mvr";
import type { FixtureParams } from "../../shared/lens/stage/schema";
import { sparseStageScenes } from "../../tests/fixtures/mvr/sparse-stage";

it("reports sparse occupied slots, GDTF mode and MVR breaks without claiming all footprint slots are used", () => {
  const { scene } = sparseStageScenes().find(c => c.id === "concert")!;
  const target = scene.objects.find(o => o.params.authoredDmx)!;
  const p = target.params as FixtureParams;
  expect(occupiedPatch(p).map(n => [n.universe, n.slot])).toEqual([[7, 501], [7, 502], [7, 509], [7, 510], [8, 24]]);
  const other = scene.objects.find(o => o.kind === "fixture" && o.id !== target.id && o.params.type !== "moving head")!;
  Object.assign(other.params, { universe: 7, address: 505 });
  expect(patchProblems(scene.objects)).toEqual([]);
  expect(() => inspectRig(scene)).not.toThrow();
  const mvr = unzipSync(rigMvr(scene)), profile = Object.keys(mvr).find(n => n.startsWith("Scenographist_custom_"))!;
  const description = strFromU8(unzipSync(mvr[profile])["description.xml"]);
  expect(description).toContain('DMXMode Name="Sparse Pan/Tilt 16bit"');
  expect(description).toContain('DMXBreak="1" Offset="9,10"');
  expect(description).toContain('DMXBreak="2" Offset="1"');
  expect(generalSceneDescription(scene)).toContain('<Address break="0">3573</Address><Address break="1">3608</Address>');
  expect(mvrPatchCsv(scene)).toContain("Sparse Pan/Tilt 16bit");
  Object.assign(other.params, { address: 510 });
  expect(() => inspectRig(scene)).toThrow("overlapping DMX");
  Object.assign(other.params, { address: 505 });
  Object.assign(p, { address: 505 });
  expect(() => inspectRig(scene)).toThrow("crosses a DMX universe");
});

it("rejects malformed channel offsets and keeps generated GDTF bytes across a controlled focus change", () => {
  const { scene } = sparseStageScenes().find(c => c.id === "concert")!;
  const target = scene.objects.find(o => o.params.authoredDmx)!;
  function definition() {
    const zip = unzipSync(rigMvr(scene));
    return zip[Object.keys(zip).find(n => n.startsWith("Scenographist_custom_"))!];
  }
  const original = definition();
  (target.params as FixtureParams).focus = { x: 4, y: 1, z: 2 };
  expect(definition()).toEqual(original);
  (target.params as FixtureParams).authoredDmx!.channels[1].offsets = [1, 2];
  expect(() => inspectRig(scene)).toThrow("invalid fixture definition");
});

it("prepares only the selected focus property and refuses a return after the mounting frame changes", async () => {
  const { canonicalJson, sha256Hex } = await import("../../shared/export/take-publication");
  const { prepareMvrFocusReturn } = await import("../../shared/export/mvr-return");
  const { scene } = sparseStageScenes().find(c => c.id === "concert")!;
  const current = { ...structuredClone(scene), revision: scene.revision + 1 };
  const fixture = current.objects.find(o => o.params.authoredDmx)!;
  fixture.params.address = 121;
  const digest = await sha256Hex(canonicalJson(scene));
  const returned = { fixtureId: fixture.id, sourceDigest: digest, focusMm: { x: 4000, y: -2000, z: 1000 } };
  const batch = await prepareMvrFocusReturn(scene, current, returned, digest, current.revision);
  expect(batch.ops).toEqual([{ type: "set params", id: fixture.id, params: {
    ...fixture.params, focus: { x: 4, y: 1, z: 2 },
  } }]);
  fixture.rotation.y += 5;
  await expect(prepareMvrFocusReturn(scene, current, returned, digest, current.revision)).rejects.toThrow("mounting or definition changed");
});

it("the patch shown on screen and the rig writer agree on which patches can be written (#848)", () => {
  const { scene } = sparseStageScenes().find(c => c.id === "concert")!;
  const fixtures = scene.objects.filter(o => o.kind === "fixture");
  const sparse = fixtures.find(o => o.params.authoredDmx)!;
  const others = fixtures.filter(o => o !== sparse);
  let written = 0, refused = 0;
  for (const base of [1, 480, 495, 500, 503, 504, 512]) for (const at of [1, 480, 488, 489, 495, 496, 503, 509, 510, 511, 512]) {
    Object.assign(sparse.params, { universe: 1, address: base });
    others.forEach((o, i) => Object.assign(o.params, i ? { universe: 20 + i, address: 1 } : { universe: 1, address: at }));
    let ok = true;
    try { inspectRig(scene); } catch { ok = false; }
    expect(patchProblems(scene.objects).length === 0, `sparse at ${base}, other at ${at}`).toBe(ok);
    ok ? written++ : refused++;
  }
  expect(Math.min(written, refused)).toBeGreaterThan(5);
});
