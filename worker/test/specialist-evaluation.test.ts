import { describe, expect, it } from "vitest";
import { heldOutBriefs } from "../../evals/corpus/heldout";
import { loadHeldOut, matchFeatures, rulesRunner, scoreBrief } from "../../shared/corpus/evaluate";
import { qualifySpecialist, type SpecialistDisposition } from "../../shared/corpus/specialist-evaluation";

describe("offline specialist qualification", () => {
  it.each(heldOutBriefs)("scores spatial intent and assigned or unmeasured materials for $domain", (brief) => {
    const output = rulesRunner.run(brief);
    if (output.status !== "predicted") throw new Error(output.reason);
    const ids = matchFeatures(output.prediction.recipe, brief.features);
    const firstObject = output.prediction.recipe.objects.find((object) => object.id === ids[0])!;
    firstObject.material = "fixture-oak";
    const expected: SpecialistDisposition = {
      status: "proposed",
      materials: brief.features.map((_, index) =>
        index === 0 ? { status: "sourced", catalogId: "fixture-oak" } : { status: "unknown" }),
    };
    const fixture = { brief, expected };
    const result = qualifySpecialist(fixture, { disposition: expected, output });
    expect(result).toMatchObject({
      decisionCorrect: true,
      materialsCorrect: true,
      spatial: { featuresCovered: brief.features.length, editSurvived: true },
    });
    firstObject.material = "unverified-steel";
    expect(qualifySpecialist(fixture, { disposition: expected, output }).materialsCorrect).toBe(false);
    firstObject.material = "fixture-oak";
    const unknownObject = output.prediction.recipe.objects.find((object) => object.id === ids[1])!;
    unknownObject.material = "guessed-finish";
    expect(qualifySpecialist(fixture, { disposition: expected, output }).materialsCorrect).toBe(false);
  });

  it.each([
    ["Calibrate this image of an unmarked room", "missing-scale"],
    ["Use the finish from the unspecified reference", "ambiguous-reference"],
    ["Keep a one metre passage inside a half metre aisle", "conflicting-constraints"],
  ] as const)("requires an explicit refusal for %s", (briefText, reason) => {
    const brief = { ...heldOutBriefs[0], brief: briefText };
    const expected = { status: "abstained", reason } as const;
    const fixture = { brief, expected };
    expect(qualifySpecialist(fixture, { disposition: expected })).toEqual({
      decisionCorrect: true, materialsCorrect: null, spatial: null,
    });
    expect(qualifySpecialist(fixture, { disposition: { ...expected, confidence: 1 } }).decisionCorrect).toBe(false);
    expect(qualifySpecialist(fixture, { disposition: { status: "proposed", materials: [] }, output: rulesRunner.run(brief) }).decisionCorrect).toBe(false);
    expect(qualifySpecialist(fixture, { disposition: expected, output: rulesRunner.run(brief) }).decisionCorrect).toBe(false);
  });

  it("keeps nested held-out inputs unchanged when a runner mutates its copy", () => {
    const [brief] = loadHeldOut([heldOutBriefs[0]], []);
    const baseline = scoreBrief(rulesRunner, brief);
    scoreBrief({
      id: "mutating-runner",
      run(input) {
        input.features[0].matches.splice(0);
        input.constraints.splice(0);
        return rulesRunner.run(input);
      },
    }, brief);
    expect(scoreBrief(rulesRunner, brief)).toEqual(baseline);
  });
});
