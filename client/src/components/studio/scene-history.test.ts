import { expect, it } from "vitest";
import type { SceneLog, SceneOp } from "@shared/scene";
import { defaultArchSettings } from "@shared/lens/arch/schema";
import { describeHistoryOps } from "./scene-history";

const arch = (units: "metric" | "imperial", more = {}): SceneOp =>
  ({ type: "set scene setting", key: "lens-arch", value: { ...defaultArchSettings, units, ...more } });
const move: SceneOp = { type: "move", id: "box", position: { x: 0, y: 0, z: 0 } };
const entry = (revision: number, ops: SceneOp[], more = {}) =>
  ({ revision, ops, source: "drawn", userId: "u", time: "2026-12-23T10:00:00Z", provenance: {}, ...more }) as unknown as SceneLog;
const lines = (log: SceneLog[]) => log.map((e) => describeHistoryOps(log, e, (id) => (id === "box" ? "Riser" : undefined)));

it("names a display-unit change with its previous and new value (#839)", () => {
  expect(lines([entry(1, [move]), entry(2, [arch("imperial")]), entry(3, [move]), entry(4, [arch("metric")])])).toEqual([
    "move Riser",
    "display units metres → feet & inches · labels only, sizes unchanged",
    "move Riser",
    "display units feet & inches → metres · labels only, sizes unchanged",
  ]);
});
it("does not call another architecture edit a unit change", () => {
  expect(lines([entry(1, [arch("imperial")]), entry(2, [arch("imperial", { minRouteWidth: 1.2 })])])[1]).toBe("set architecture settings");
});
it("leaves the previous value out when the history cannot show it", () => {
  const unknown = "set architecture settings · display units metres";
  // Older entries trimmed, a gap in the log, and a restored take that replaced the settings.
  expect(lines([entry(40, [move]), entry(41, [arch("metric")])])[1]).toBe(unknown);
  expect(lines([entry(1, [arch("imperial")]), entry(3, [arch("metric")])])[1]).toBe(unknown);
  expect(lines([entry(1, [arch("imperial")]), entry(2, [], { snapshotRequired: true }), entry(3, [arch("metric")])])[2]).toBe(unknown);
});
it("names a change to the assumed sizes in words", () => {
  expect(lines([entry(1, [{ type: "set scene setting", key: "assumed-sizes", value: { version: 1, parts: [] } }])])).toEqual(["Assumed sizes updated"]);
});
it("names other settings by key", () => {
  expect(lines([entry(1, [{ type: "set scene setting", key: "blockout", value: {} }])])).toEqual(["set scene setting blockout"]);
});
