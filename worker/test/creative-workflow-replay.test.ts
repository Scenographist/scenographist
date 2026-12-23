import { expect, it } from "vitest";
import { replayWorkflowFixture, type OfflineFixtureAdapter } from "../../shared/creative-workflow-replay";

const m = (value: number) => ({ value, unit: "m" });
const scene = { kind: "scene", values: { openingM: 2, protectedMark: -3, concealFirstVisit: true } } as const;
const cases = [
  { name: "reference-led image study", input: { kind: "reference", values: { measured: true, lineUnits: 4000 } },
    steps: [{ id: "C12", version: "1.0.0", parameters: { reference: "synthetic-plan", metresPerUnit: m(.001) } },
      { id: "C02", version: "1.0.0", parameters: { camera: "fixed", eyeHeight: m(1.6) } }],
    expected: { widthM: 4, camera: "fixed", eyeHeightM: 1.6 } },
  { name: "CAD parameter revision", input: scene,
    steps: [{ id: "C06", version: "1.0.0", parameters: { target: "opening", width: m(2.2) } },
      { id: "C05", version: "1.0.0", parameters: { width: m(2.2), depth: m(.4) } }],
    expected: { widthM: 2.2, depthM: .4, protectedMark: -3 } },
  { name: "narrative camera sequence", input: scene,
    steps: [{ id: "C07", version: "1.0.0", parameters: { performer: "guide", markX: m(1) } },
      { id: "C11", version: "1.0.0", parameters: { visit: "gallery-return", eyeHeight: m(1.6) } }],
    expected: { visit: "gallery-return", eyeHeightM: 1.6, guideMark: 1, concealFirstVisit: true } },
] satisfies { name: string; input: Parameters<typeof replayWorkflowFixture>[0]; steps: Parameters<typeof replayWorkflowFixture>[1]; expected: Record<string, unknown> }[];

const fixture: OfflineFixtureAdapter["evaluate"] = ({ step, input, expectedOutput }): ReturnType<OfflineFixtureAdapter["evaluate"]> => {
  const p = step.parameters;
  const metres = (key: string) => (p[key] as { value: number }).value;
  const original = input.values;
  switch (step.id) {
    case "C12": {
      if (original.measured !== true) throw new Error("Verified reference scale required");
      return { kind: expectedOutput, values: { widthM: Number(original.lineUnits) * metres("metresPerUnit") }, presentation: "compact" };
    }
    case "C02":
      return { kind: expectedOutput, values: { ...original, camera: String(p.camera), eyeHeightM: metres("eyeHeight") }, presentation: "compact" };
    case "C06":
      if (p.target !== "opening" || typeof original.openingM !== "number") throw new Error("Opening does not exist");
      return { kind: expectedOutput, values: { ...original, openingM: metres("width") }, presentation: "compact" };
    case "C05":
      if (original.openingM !== metres("width")) throw new Error("Part width does not match revised opening");
      return { kind: expectedOutput, values: { widthM: metres("width"), depthM: metres("depth"), protectedMark: original.protectedMark }, presentation: "compact" };
    case "C07":
      return { kind: expectedOutput, values: { ...original, guideMark: metres("markX") }, presentation: "compact" };
    case "C11":
      return { kind: expectedOutput, values: { visit: String(p.visit), eyeHeightM: metres("eyeHeight"), guideMark: original.guideMark, concealFirstVisit: original.concealFirstVisit }, presentation: "compact" };
    default: throw new Error("No synthetic receiver for this workflow");
  }
};

it.each(cases)("replays $name and permits presentation-only alternate artifacts", async ({ input, steps, expected }) => {
  const primary = { id: "synthetic-compact", evaluate: fixture };
  const alternate: OfflineFixtureAdapter = { id: "synthetic-expanded", evaluate: (request) => ({ ...fixture(request), presentation: "expanded" }) };
  const first = await replayWorkflowFixture(input, steps, primary);
  expect(first).toEqual(await replayWorkflowFixture(input, steps, primary));
  const second = await replayWorkflowFixture(input, steps, alternate);
  expect(first.final.values).toEqual(expected);
  expect(first.final).toEqual(second.final);
  expect(first.recipeDigest).toEqual(second.recipeDigest);
  expect(first.fixtureDigest).toEqual(second.fixtureDigest);
  for (const [index, step] of first.receipts.entries()) {
    expect(step.semanticDigest).toBe(second.receipts[index].semanticDigest);
    expect(step.artifactDigest).not.toBe(second.receipts[index].artifactDigest);
    expect(step.inputDigest).toBe(index === 0 ? first.fixtureDigest : first.receipts[index - 1].semanticDigest);
  }
});

it("refuses invalid source evidence, mismatched receivers and unapproved units", async () => {
  const { input, steps } = cases[0];
  await expect(replayWorkflowFixture({ ...input, values: { ...input.values, measured: false } }, steps, { id: "compact", evaluate: fixture })).rejects.toThrow(/Verified reference scale/);
  await expect(replayWorkflowFixture(input, steps, { id: "wrong", evaluate: request => ({ ...fixture(request), kind: "package" }) })).rejects.toThrow(/incompatible artifact/);
  await expect(replayWorkflowFixture(scene, [{ id: "C06", version: "1.0.0", parameters: { target: "opening", width: { value: 2, unit: "ft" } } }], { id: "compact", evaluate: fixture })).rejects.toThrow();
});
