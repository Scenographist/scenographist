import { describe, expect, it } from "vitest";
import { applyOps, validateScene } from "../../shared/scene";
import { experienceOf, experienceOp } from "../../shared/lens/experience/saved";
import { previewSavedAlternatives, savedAlternativeEdit } from "../../shared/spatial-eval/saved-alternatives";
import { layoutFixture, layoutSeed } from "../../tests/fixtures/experience/saved-alternatives";

describe("alternatives derived from a saved Studio exhibition", () => {
  it("checks both real doorway paths against independently computed distances and retains repeat-visit IDs", () => {
    const scene = applyOps(layoutSeed, layoutFixture());
    const old = structuredClone(scene);
    const preview = previewSavedAlternatives(scene, "walking");
    expect(scene).toEqual(old);
    expect(preview).toEqual(previewSavedAlternatives(scene, "walking"));
    expect(preview.candidates).toHaveLength(2);
    const [shorter, longer] = preview.candidates;
    expect(shorter.metres).toBeCloseTo(12 + 2 * (3 + Math.sqrt(13)), 12);
    expect(longer.metres).toBeCloseTo(20 + 2 * (3 + Math.sqrt(13)), 12);
    expect(shorter.doors).toEqual([{ id: "lower-door", widthM: 2.5 }, { id: "east-door", widthM: 2.5 }]);
    expect(longer.doors).toEqual([{ id: "upper-door", widthM: 2.5 }, { id: "east-door", widthM: 2.5 }]);
    expect(shorter.moved).toEqual(["moveable-plinth"]);
    expect(longer.moved).toEqual([]);
    const edit = savedAlternativeEdit(scene, preview, shorter.id);
    const after = applyOps(scene, [...edit.moves, experienceOp(edit.plan)]);
    expect(validateScene(after)).toEqual([]);
    expect(experienceOf(after)!.routes[0].stopIds).toEqual(experienceOf(scene)!.routes[0].stopIds);
    expect(experienceOf(after)!.routes[0].zoneIds).toEqual(experienceOf(scene)!.routes[0].zoneIds);
    expect(experienceOf(after)!.routes[0].waypointIds).toEqual(expect.arrayContaining(["w1", "m1", "e1", "m2", "w2"]));
    expect(after.objects.find(o => o.id === "locked-exhibit")).toEqual(scene.objects.find(o => o.id === "locked-exhibit"));
    expect(() => savedAlternativeEdit({ ...scene, revision: scene.revision + 1 }, preview, shorter.id)).toThrow(/Scene changed/);
  });

  it("ignores untrusted preview operations and refuses one remaining alternative", () => {
    const scene = applyOps(layoutSeed, layoutFixture());
    const preview = previewSavedAlternatives(scene, "walking");
    preview.candidates[0].ops = [{ type: "remove", id: "locked-exhibit" }];
    expect(savedAlternativeEdit(scene, preview, preview.candidates[0].id).moves.map(op => op.id)).toEqual(["moveable-plinth"]);
    const fixed = structuredClone(scene);
    fixed.objects.find(o => o.id === "moveable-plinth")!.locked = true;
    expect(previewSavedAlternatives(fixed, "walking")).toMatchObject({ candidates: [], reason: expect.any(String) });
    const visual = structuredClone(scene);
    for (const opening of visual.objects.filter(o => o.kind === "opening")) opening.provenance = "visual only";
    expect(() => previewSavedAlternatives(visual, "walking")).toThrow(/No usable authored door/);
  });
});
