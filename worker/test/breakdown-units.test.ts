import { expect, it } from "vitest";
import cases from "../../evals/breakdown/cases.json";
import { explicitDimensions, explicitUnitConflicts, statedAxes } from "../../shared/breakdown-units";
import { modelBreakdownSchema, normalizeBreakdownRows } from "../../shared/breakdown";

const at = (brief: string, phrase: string) => {
  const start = brief.indexOf(phrase);
  return { start, end: start + phrase.length };
};
const dims = (brief: string, phrase: string) => explicitDimensions(brief, at(brief, phrase)).map(d => [d.axis, Number(d.metres.toFixed(6))]);

it("leaves the seven normal recorded briefs without a conflict", () => {
  for (const fixture of cases) {
    const rows = normalizeBreakdownRows(modelBreakdownSchema.parse(fixture.response).rows, fixture.brief, fixture.fixedDimensions);
    expect(explicitUnitConflicts(rows, fixture.brief), fixture.id).toEqual([]);
    expect(rows.every(row => explicitDimensions(fixture.brief, row.source!).length === 3), fixture.id).toBe(true);
  }
});

it("reads explicit metric, imperial and compound statements in the phrase's own sentence", () => {
  expect(dims("INT. OPERA HOUSE. Place two platforms, each 3 m wide, 2 metres deep and 1.75 m high. Add a 9 m wide cyc.", "two platforms"))
    .toEqual([["width", 3], ["depth", 2], ["height", 1.75]]);
  expect(dims("One flat 4 ft 6 in wide, 1' deep and 10 ft tall.", "One flat")).toEqual([["width", 1.3716], ["depth", 0.3048], ["height", 3.048]]);
  expect(dims("A plinth 1200 mm wide, 60 cm deep and .9 m high", "A plinth")).toEqual([["width", 1.2], ["depth", 0.6], ["height", 0.9]]);
});

it("does not establish a value from bare, hedged, ranged, repeated, preceding or other-sentence statements", () => {
  expect(dims("A bench 180 wide and 45 high.", "A bench")).toEqual([]);
  expect(dims("A bench about 1.8 m wide, roughly 0.45 m deep, up to 0.5 m high.", "A bench")).toEqual([]);
  expect(dims("A truss 2-3 m wide, 2 to 3 m deep, 0.3 or 0.4 m high.", "A truss")).toEqual([]);
  expect(dims("A bench 1.8 m wide, a table 2 m wide, both 0.45 m high.", "A bench")).toEqual([["height", 0.45]]);
  expect(dims("At 1.8 m wide, a bench.", "a bench")).toEqual([]);
  expect(dims("A bench. It is 1.8 m wide.", "A bench")).toEqual([]);
  expect(dims("A runner 6 m long.", "A runner")).toEqual([]);
});

it("names the conflict and recognised unit signatures, within half a millimetre", () => {
  const brief = "Place one lectern 60 cm wide, 50 cm deep and 120 cm high.", source = at(brief, "one lectern");
  const row = (width: number) => ({ element: "Lectern", size: { width, depth: 0.5, height: 1.2 }, source });
  expect(explicitUnitConflicts([row(0.6004)], brief)).toEqual([]);
  expect(explicitUnitConflicts([row(60), row(0.006), row(0.06), row(0.9)], brief).map(c => c.signature)).toEqual([
    "centimetres read as metres", "converted to centimetres twice", "off by a factor of ten", null,
  ]);
  expect(explicitUnitConflicts([{ ...row(60), source: null }], brief)).toEqual([]);
});

it("counts a size as given where the phrase or its listed line holds that value, and refuses no more runs for it", () => {
  const size = { width: 2.4, depth: 0.45, height: 0.5 };
  const given = (brief: string, phrase: string) => statedAxes(size, at(brief, phrase), brief);
  const brief = "A hall with an oak bench 2.40 m wide by the door, a table 2 m wide and a rug 3 m wide.";
  expect(given(brief, "oak bench 2.40 m wide")).toEqual(["width"]);
  expect(given(brief, "a table 2 m wide")).toEqual([]);
  expect(explicitUnitConflicts([{ element: "Bench", size: { ...size, width: 3 }, source: at(brief, "oak bench 2.40 m wide") }], "A hall with an oak bench 2.40 m wide.")).toEqual([]);
  // The word before the phrase still counts: "about 2.4 m" gives no size.
  expect(given("A hall with about 2.4 m wide oak bench.", "2.4 m wide oak bench")).toEqual([]);
  const listed = "Lamp | light | 1 | 1m x 1m x 1m | steel\nBench | prop | 1 | 2.4m x 0.45m x 0.6m | oak";
  for (const phrase of ["Bench", listed.split("\n")[1]]) expect(given(listed, phrase), phrase).toEqual(["width", "depth"]);
  expect(given(listed, "Lamp")).toEqual([]);
});
