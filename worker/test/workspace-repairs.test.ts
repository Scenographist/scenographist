import { describe, expect, it } from "vitest";
import { AUTHORING_REQUIREMENTS } from "../../shared/authoring-constraints";
import type { Scene } from "../../shared/scene";
import type { SpatialQuantity } from "../../shared/spatial-intent";
import { workspacePlan, type WorkspaceAction } from "../../shared/workspace-edit";
import { workspaceHelp } from "../../shared/workspace-repairs";
import { primitive } from "./scene-fixtures";

const quantity = (text: string, locale: SpatialQuantity["locale"] = "en"): SpatialQuantity => ({ text, locale, evidence: "designer-supplied" });
const box = (id: string, x: number, z = 0, width = 1) => ({ ...primitive("box", id, {
  position: { x, y: 1, z }, size: { width, height: 1, depth: 1 },
}), provenance: "exact" as const });
const apart = (id: string, a: string, b: string, metres: number) => ({ id, requirement: `Keep ${a} and ${b} apart`, kind: "minimum-centre-distance", objects: [a, b], metres });
const wide = (object: string, metres: number) => ({ id: `wide-${object}`, requirement: `Keep ${object} wide enough`, kind: "minimum-width", object, metres });
const scene = (objects: Scene["objects"], rules: unknown[], width = 24): Scene => ({
  id: "fixture", projectId: "fixture", title: "Venue", discipline: "stage", bounds: { width, height: 12, depth: 18 },
  revision: 2, settings: { [AUTHORING_REQUIREMENTS]: rules }, objects,
});
const moveX = (text: string, locale?: SpatialQuantity["locale"]): WorkspaceAction => ({ kind: "position", axis: "x", target: "a", quantity: quantity(text, locale) });
const width = (text: string, mode: "delta" | "absolute" = "absolute"): WorkspaceAction => ({ kind: "resize", axis: "width", mode, target: "a", quantity: quantity(text) });
const offered = (s: Scene, action: WorkspaceAction) => {
  const help = workspaceHelp(s, action);
  if (help?.state !== "alternatives") throw new Error(JSON.stringify(help));
  return help.alternatives.map(a => a.after);
};

describe("alternatives to a blocked edit", () => {
  const pair = scene([box("a", 0), box("b", 4)], [apart("clear", "a", "b", 3)]);

  it("offers the closest passing value on each side, nearest first", () => {
    // b is at 4 m and must stay 3 m away, so a may be at 1 m or less, or at 7 m or more.
    expect(offered(pair, moveX("2 m"))).toEqual([1, 7]);
    expect(offered(pair, moveX("6 m"))).toEqual([7, 1]);
  });
  it("rounds an awkward distance outward to a whole millimetre that still passes", () => {
    // b is 1 m off in depth, so the exact limit is 4 - sqrt(8) = 1.171572...
    const offset = scene([box("a", 0), box("b", 4, 1)], [apart("clear", "a", "b", 3)]);
    expect(offered(offset, moveX("2 m"))).toEqual([1.171, 6.829]);
  });
  it("agrees with trying every centimetre", () => {
    const three = scene([box("a", -5), box("b", 0), box("c", 5, 2)], [apart("ab", "a", "b", 2), apart("ac", "a", "c", 2.5)]);
    const passing = Array.from({ length: 2301 }, (_, i) => i - 1150).filter(cm => cm !== -500 && workspacePlan(three, moveX(`${cm} cm`)).state === "ready");
    for (const asked of [-1, 1, 4, 6]) {
      const below = Math.max(...passing.filter(cm => cm < asked * 100)) / 100, above = Math.min(...passing.filter(cm => cm > asked * 100)) / 100;
      const got = offered(three, moveX(`${asked} m`)).sort((a, b) => a - b);
      expect(got).toHaveLength(2);
      expect(got[0] - below).toBeGreaterThanOrEqual(-1e-9);
      expect(got[0] - below).toBeLessThan(0.01);
      expect(above - got[1]).toBeGreaterThanOrEqual(-1e-9);
      expect(above - got[1]).toBeLessThan(0.01);
    }
  });
  it("returns actions that pass the full guard, keep the notation and say they were computed", () => {
    const help = workspaceHelp(pair, moveX("2,5 m", "fr"));
    if (help?.state !== "alternatives") throw new Error("expected alternatives");
    expect(help.alternatives[0].action.quantity).toEqual({ text: "1 m", locale: "fr", evidence: "checked-alternative" });
    for (const { action, after } of help.alternatives) expect(workspacePlan(pair, action)).toMatchObject({ state: "ready", after });
  });
  it("answers a change in width as a change, and a relative move as a distance on the same side", () => {
    const opening = scene([box("a", 0, 0, 2)], [wide("a", 1.8)]);
    const narrower = workspaceHelp(opening, width("-50 cm", "delta"));
    expect(narrower).toMatchObject({ state: "alternatives", alternatives: [{ after: 1.8, action: { mode: "delta", quantity: { text: "-0.2 m" } } }] });
    // The audience's left of b is below 4 m, so 7 m is not an answer to "left".
    const left: WorkspaceAction = { kind: "relative", target: "a", reference: "b", direction: "left", observer: "facing-negative-z", quantity: quantity("2 m") };
    expect(workspaceHelp(pair, left)).toMatchObject({ state: "alternatives", alternatives: [{ after: 1, action: { direction: "left", quantity: { text: "3 m" } } }] });
    expect(offered(pair, left)).toHaveLength(1);
  });
  it("offers the boundary itself when the request lies outside it", () => {
    expect(offered(scene([box("a", 0)], []), moveX("20 m"))).toEqual([11.5]);
    expect(offered(scene([box("a", 10)], []), width("9 m"))).toEqual([4]);
  });

  it("proves a conflict and names only the requirements in it", () => {
    // Room 6 m wide: a's centre stays within 2.5 m, and b in the middle needs 3 m.
    const tight = scene([box("a", 0), box("b", 0, 3)], [wide("b", 0.5), apart("clear", "a", "b", 4)], 6);
    expect(workspaceHelp(tight, moveX("1 m"))).toMatchObject({ state: "conflict", requirements: ["Keep a and b apart"] });
  });
  it("says there is no room when the side asked for lies outside the boundary", () => {
    // b's centre is at the left limit for a 1 m box, so nothing fits further left.
    const edge = scene([box("a", 0), box("b", -11.5)], []);
    const left: WorkspaceAction = { kind: "relative", target: "a", reference: "b", direction: "left", observer: "facing-negative-z", quantity: quantity("1 m") };
    expect(workspaceHelp(edge, left)).toEqual({ state: "no-room" });
  });
  it("names a requirement this value cannot affect", () => {
    const elsewhere = scene([box("a", 0), box("b", 4), box("c", 5, 3)], [apart("clear", "a", "b", 3), apart("bc", "b", "c", 9)]);
    expect(workspaceHelp(elsewhere, moveX("-2 m"))).toMatchObject({ state: "conflict", requirements: ["Keep b and c apart"] });
  });
  it("says so when the current value is already the closest", () => {
    expect(workspaceHelp(scene([box("a", 0, 0, 1)], [wide("a", 1)]), width("80 cm"))).toEqual({ state: "keep-current", current: 1 });
  });
  it("measures a height from the base, which stays where it is", () => {
    const height = (text: string, mode: "delta" | "absolute" = "absolute"): WorkspaceAction => ({ kind: "resize", axis: "height", mode, target: "a", quantity: quantity(text) });
    const on = (floor: number, tall = 1, rules: unknown[] = [], others: Scene["objects"] = []) =>
      scene([{ ...box("a", 0), position: { x: 0, y: floor + tall / 2, z: 0 }, size: { width: 1, height: tall, depth: 1 } }, ...others], rules);
    // The venue is 12 m high.
    expect(workspaceHelp(on(0), height("2 m"))).toBeNull();
    expect(offered(on(0), height("13 m"))).toEqual([12]);
    expect(offered(on(3), height("20 m", "delta"))).toEqual([9]);
    expect(workspaceHelp(on(3, 9), height("10 m"))).toEqual({ state: "keep-current", current: 9 });
    expect(workspaceHelp(on(-0.5), height("2 m"))).toEqual({ state: "no-room" });
    // b hangs at 5 m and must stay 3 m from the centre of a, so a may be up to 4 m tall, or 16 m, which does not fit.
    const under = on(0, 1, [apart("clear", "a", "b", 3)], [{ ...box("b", 0), position: { x: 0, y: 5, z: 0 }, size: { width: 1, height: 0.2, depth: 1 } }]);
    expect(offered(under, height("4.3 m"))).toEqual([4]);
    for (let cm = 5; cm <= 1200; cm += 5) if (cm !== 100)
      expect(workspacePlan(under, height(`${cm} cm`)).state, `${cm} cm`).toBe(cm <= 400 ? "ready" : "blocked");
  });
  it("does not offer a value another scene check refuses", () => {
    // 7 m is free of b but overlaps c; 1 m overlaps d.
    const crowded = scene([box("a", -9), box("b", 4), box("c", 7.2), box("d", 0.8)], [apart("clear", "a", "b", 3)]);
    expect(workspaceHelp(crowded, moveX("4 m"))).toEqual({ state: "other-checks", messages: ["Sibling objects in the same group overlap"] });
  });
  it("keeps locked, unmeasurable and malformed cases apart", () => {
    const locked = structuredClone(pair);
    locked.objects[0].locked = true;
    expect(workspaceHelp(locked, moveX("2 m"))).toEqual({ state: "locked" });
    expect(workspaceHelp(scene([box("a", 0)], [apart("clear", "a", "gone", 3)]), moveX("2 m"))).toEqual({ state: "unknown", requirements: ["Keep a and gone apart"] });
    expect(workspaceHelp(scene([box("a", 0)], [{ id: "bad" }]), moveX("2 m"))).toEqual({ state: "unknown", requirements: [] });
  });
  it("adds nothing to an edit that is ready or needs a question, and leaves the scene alone", () => {
    const before = structuredClone(pair);
    expect(workspaceHelp(pair, moveX("-2 m"))).toBeNull();
    expect(workspaceHelp(pair, moveX("2"))).toBeNull();
    workspaceHelp(pair, moveX("2 m"));
    expect(pair).toEqual(before);
  });
});
