import { expect, it } from "vitest";
import cases from "../../evals/breakdown/cases.json";
import labels from "../../evals/breakdown/labels.json";
import { evaluateBreakdownRecording, type ExpectedBreakdownElement } from "../../shared/breakdown-evaluation";

const expected = labels as Record<string, ExpectedBreakdownElement[]>;
const sample = cases[0];
it.each(cases)("compares $domain against separately authored dimensions, quantities and explicit materials", fixture => {
  expect(evaluateBreakdownRecording(fixture, expected[fixture.id])).toMatchObject({
    inputValid: true, structuredValid: true, acceptedByValidator: true, geometryValid: true,
    labelsComplete: true, dimensionsMatchLabels: true, quantitiesMatchLabels: true,
    materialsMatchLabels: expected[fixture.id].some(label => label.material !== null) ? true : null, dimensionallyConsistent: true, error: null,
  });
});
it("detects plausible wrong dimensions that fit the scene and retain a valid quotation", () => {
  const fixture = structuredClone(sample);
  fixture.response.rows[0].size.width = 4; // Brief explicitly says 3 m.
  // The brief states "3 m wide" with an explicit unit, so the local check refuses it.
  expect(evaluateBreakdownRecording(fixture, expected.theatre)).toMatchObject({
    structuredValid: true, acceptedByValidator: false, geometryValid: null,
    unitConflicts: ['Platform width is 4 m but the brief states "3 m wide" (3 m)'],
  });
  // Hedged prose cannot establish the value; then only the authored labels catch it.
  fixture.brief = fixture.brief.replace("each 3 m wide", "each about 3 m wide");
  expect(evaluateBreakdownRecording(fixture, expected.theatre)).toMatchObject({
    structuredValid: true, acceptedByValidator: true, geometryValid: true, unitConflicts: [],
    verifiedSources: 2, dimensionsMatchLabels: false, dimensionallyConsistent: false,
  });
});
it("detects changed quantities and explicit materials without inventing a catalogue restriction", () => {
  const fixture = structuredClone(sample);
  fixture.response.rows[0].quantity = 1;
  fixture.response.rows[0].material = "unobtanium";
  expect(evaluateBreakdownRecording(fixture, expected.theatre)).toMatchObject({
    acceptedByValidator: true, geometryValid: true, dimensionsMatchLabels: true,
    quantitiesMatchLabels: false, materialsMatchLabels: false, dimensionallyConsistent: false,
  });
});
it("does not score an unspecified material or depend on response row order", () => {
  const fixture = structuredClone(sample);
  fixture.response.rows[1].material = "assumed neutral marker";
  fixture.response.rows.reverse();
  expect(evaluateBreakdownRecording(fixture, expected.theatre)).toMatchObject({
    dimensionallyConsistent: true, materialsMatchLabels: true,
  });
});
it("reports missing or ambiguous labels without claiming dimensional consistency", () => {
  expect(evaluateBreakdownRecording(sample)).toMatchObject({ geometryValid: true, labelsComplete: false, dimensionallyConsistent: null });
  expect(evaluateBreakdownRecording(sample, [expected.theatre[0], expected.theatre[0]])).toMatchObject({
    labelsComplete: false, dimensionallyConsistent: false,
  });
});
it("records malformed JSON, invalid input and conflicting bounds as per-case failures", () => {
  expect(evaluateBreakdownRecording({ ...sample, response: '{"truncated":' }, expected.theatre)).toMatchObject({ structuredValid: false, acceptedByValidator: false, error: expect.any(String) });
  expect(evaluateBreakdownRecording({ ...sample, brief: "x".repeat(20001) }, expected.theatre)).toMatchObject({ inputValid: false, acceptedByValidator: false });
  const fixture = structuredClone(sample);
  fixture.response.rows[0].size.width = 25;
  expect(evaluateBreakdownRecording(fixture, expected.theatre)).toMatchObject({
    structuredValid: true, acceptedByValidator: false, geometryValid: null, error: expect.any(String),
  });
});
it("distinguishes structurally valid output from missing content and invented attribution", () => {
  expect(evaluateBreakdownRecording({ ...sample, response: { ...sample.response, missing: ["objects"] } }, expected.theatre)).toMatchObject({
    structuredValid: true, acceptedByValidator: false,
  });
  const fixture = structuredClone(sample);
  fixture.response.rows[0].sourcePhrase = "invented source";
  expect(evaluateBreakdownRecording(fixture, expected.theatre)).toMatchObject({
    acceptedByValidator: true, dimensionallyConsistent: true, verifiedSources: 1, assumedRows: 1,
  });
});
