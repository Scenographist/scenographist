import { describe, expect, it } from "vitest";
import { AUTHORING_REQUIREMENTS } from "../../shared/authoring-constraints";
import type { Scene } from "../../shared/scene";
import type { SpatialQuantity } from "../../shared/spatial-intent";
import { workspacePlan, type WorkspaceAction } from "../../shared/workspace-edit";
import { workspaceHelp, type TriedValue } from "../../shared/workspace-repairs";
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
  it("answers a request in feet in feet, to an eighth of an inch that still passes", () => {
    const texts = (s: Scene, action: WorkspaceAction) => {
      const help = workspaceHelp(s, action);
      if (help?.state !== "alternatives") throw new Error(JSON.stringify(help));
      for (const a of help.alternatives) expect(workspacePlan(s, a.action)).toMatchObject({ state: "ready", after: expect.closeTo(a.after, 6) });
      return help.alternatives.map(a => a.action.quantity.text);
    };
    // The limits are 1 m, which is 3' 3.37", and 7 m, which is 22' 11.59".
    expect(texts(pair, moveX("6 ft"))).toEqual([`3' 3 1/4"`, `22' 11 5/8"`]);
    expect(texts(pair, moveX(`6' 6"`, "fr"))).toEqual([`3' 3 1/4"`, `22' 11 5/8"`]);
    expect(texts(pair, moveX("6 pieds", "fr"))).toEqual([`3' 3 1/4"`, `22' 11 5/8"`]);
    expect(texts(pair, moveX("6 ayak", "tr"))).toEqual([`3' 3 1/4"`, `22' 11 5/8"`]);
    expect(texts(pair, moveX("٦ أقدام", "ar"))).toEqual(["٣٩٫٢٥ بوصة", "٢٧٥٫٦٢٥ بوصة"]);
    // Metres, or both together, are answered in metres.
    for (const text of ["2 m", "200 cm", "1 m 3 ft"]) expect(texts(pair, moveX(text))).toEqual(["1 m", "7 m"]);
    // A change and a distance from an object are whole in their own terms.
    expect(texts(scene([box("a", 0, 0, 2)], [wide("a", 1.8)]), width("-2 ft", "delta"))).toEqual([`-0' 7 3/4"`]);
    const left: WorkspaceAction = { kind: "relative", target: "a", reference: "b", direction: "left", observer: "facing-negative-z", quantity: quantity("6 ft") };
    expect(texts(pair, left)).toEqual([`9' 10 1/8"`]);
    // a may be from 1.001 m to 1.003 m between b and c, and no eighth of an inch lies there.
    expect(texts(scene([box("a", -9), box("b", 0.001), box("c", 2.003)], []), moveX("2 ft"))).toEqual(["1.001 m", `-3' 3 3/8"`]);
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
  it("still offers a finer value when the rounded one is where the object already is", () => {
    // An eighth of an inch below the limit of 1 m is 0.99695 m, where a is now.
    const near = scene([box("a", 0.99695), box("b", 4)], [apart("clear", "a", "b", 3)]);
    expect(offered(near, moveX("6 ft"))[0]).toBe(1);
  });
  it("does not say to keep a value that is blocked itself", () => {
    // Only 0.4 mm are free between b and c. The next whole millimetre is where a is now, inside c.
    const stuck = scene([box("a", 5.001), box("b", 4.0001), box("c", 6.0005), box("d", -4.5, 0, 15)], []);
    expect(offered(stuck, moveX("4.9 m"))).toEqual([5.0001]);
    // With another fault in the scene the finer value fails as well, and that is what it says.
    const faulty = { ...stuck, objects: [...stuck.objects, box("e", 6.0005, 0.5)] };
    expect(workspaceHelp(faulty, moveX("4.9 m"))?.state).toBe("other-checks");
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
  it("goes on past an object in the way to the closest value that is free", () => {
    // 7 m is free of b but overlaps c, and past c is 8.2 m; 1 m overlaps d, and past d is -0.2 m.
    const crowded = scene([box("a", -9), box("b", 4), box("c", 7.2), box("d", 0.8)], [apart("clear", "a", "b", 3)]);
    expect(offered(crowded, moveX("4 m"))).toEqual([-0.2, 8.2].sort((x, y) => Math.abs(x - 4) - Math.abs(y - 4)));
    // Two in a row on one side, and nothing required.
    expect(offered(scene([box("a", -9), box("b", 0), box("c", 1.4)], []), moveX("0.1 m"))).toEqual([-1, 2.4]);
  });
  it("proves that every value is blocked, and names what is in the way", () => {
    // 6 m wide, and a 5 m box fills all but half a metre on each side.
    const full = scene([{ ...box("a", 0), position: { x: 0, y: 5, z: 0 } }, box("b", 0, 0, 5)], [], 6);
    const down: WorkspaceAction = { kind: "position", axis: "y", target: "a", quantity: quantity("1 m") };
    expect(offered(full, down)).toEqual([2]);
    full.objects[0] = { ...full.objects[0], position: { x: 0, y: 1, z: 5 } };
    expect(workspaceHelp(full, { kind: "position", axis: "z", target: "a", quantity: quantity("0 m") })).toMatchObject({ state: "alternatives" });
    const stuck = scene([{ ...box("a", 0, 5) }, box("b", 0, 0, 5)], [], 6);
    stuck.objects[1].size.depth = 18;
    expect(workspaceHelp(stuck, moveX("1 m"))).toEqual({ state: "in-the-way", objects: ["b"], requirements: [] });
  });
  it("stops at another check it cannot search past, and says which", () => {
    const stair = scene([{ ...primitive("stair", "a", { position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 2 } }), params: { riser: 0.2, going: 0.4 }, provenance: "exact" as const }], []);
    const help = workspaceHelp(stair, { kind: "resize", axis: "height", mode: "absolute", target: "a", quantity: quantity("2 m") });
    expect(help).toMatchObject({ state: "other-checks", messages: [expect.stringContaining("steps at a")] });
  });
  describe("a move in a direction", () => {
    type Offset = Extract<WorkspaceAction, { kind: "offset" }>;
    const offset = (text: string, more: Partial<Offset> = {}): Offset =>
      ({ kind: "offset", target: "a", anchor: null, direction: "left", observer: "performer", measure: null, quantity: quantity(text), ...more });
    /** The object faces 30 degrees round, so its own left runs along two axes. */
    const turned = (rules: unknown[]) => scene([{ ...box("a", -4), rotation: { x: 0, y: 30, z: 0 } }, box("b", 0, -2), box("c", 2, -5)], rules);
    const own = (text: string) => offset(text, { observer: "object" });

    it("offers the distance as it was asked for", () => {
      // b's near edge is 3 m from the near edge of a, and its far edge 4 m plus the width of a.
      expect(offered(scene([box("a", 0), box("b", 4)], []), offset("4 m"))).toEqual([3, 5]);
      // A gap is measured from edges: b keeps 3 m between centres, which leaves 2 m between the boxes.
      const near = scene([box("a", -6), box("b", 4)], [apart("clear", "a", "b", 3)]);
      expect(workspaceHelp(near, offset("1 m", { anchor: "b", direction: "left", observer: "audience", measure: "clear-gap" })))
        .toMatchObject({ state: "alternatives", requested: 1, alternatives: [{ after: 2, action: { measure: "clear-gap", quantity: { text: "2 m" } } }] });
    });
    it("says there is no room when no distance in this direction is inside", () => {
      const none = { state: "no-room" };
      // b stands at the left edge, so nothing fits on the side that was asked for.
      expect(workspaceHelp(scene([box("a", 0), box("b", -11.5)], []), offset("1 m", { anchor: "b", observer: "audience", measure: "centres" }))).toEqual(none);
      // Wider than the venue, from inside it and from beyond its edge.
      for (const x of [0, -20]) expect(workspaceHelp(scene([box("a", x, 0, 30)], []), offset("1 m"))).toEqual(none);
      // Outside in depth, which a move to the left does not change.
      expect(workspaceHelp(scene([box("a", 0, 20)], []), offset("1 m"))).toEqual(none);
    });
    it("agrees with trying every centimetre along two axes, past objects and requirements", () => {
      for (const rules of [[], [apart("ab", "a", "b", 1.8)], [apart("ab", "a", "b", 2.2), apart("ac", "a", "c", 1.5)]]) {
        const s = turned(rules), passes = (cm: number) => workspacePlan(s, own(`${cm} cm`)).state === "ready";
        const passing = Array.from({ length: 1600 }, (_, i) => i + 1).filter(passes);
        let compared = 0;
        for (let asked = 25; asked <= 1600; asked += 75) {
          if (passes(asked)) continue;
          const want = [Math.max(...passing.filter(cm => cm < asked)), Math.min(...passing.filter(cm => cm > asked))].filter(Number.isFinite).map(cm => cm / 100);
          const got = offered(s, own(`${asked} cm`)).sort((a, b) => a - b);
          expect(got, `${asked} cm`).toHaveLength(want.length);
          got.forEach((value, i) => expect(Math.abs(value - want[i]), `${asked} cm`).toBeLessThan(0.0101));
          compared++;
        }
        expect(compared).toBeGreaterThan(3);
      }
    });
    it("offers only actions that pass the full guard, and never the other side of an anchor", () => {
      const s = turned([apart("ab", "a", "b", 2.2)]), help = workspaceHelp(s, own("4 m"));
      if (help?.state !== "alternatives") throw new Error("expected alternatives");
      for (const { action } of help.alternatives) expect(workspacePlan(s, action).state).toBe("ready");
      const beside = scene([box("a", -6), box("b", 0)], [apart("clear", "a", "b", 3)]);
      expect(offered(beside, offset("1 m", { anchor: "b", observer: "audience", measure: "centres" }))).toEqual([3]);
    });
    it("proves that no distance works, and names why", () => {
      // 6 m wide: a may move 2.5 m from the middle, and b needs 4 m.
      const tight = scene([box("a", 0), box("b", 0, 3)], [apart("clear", "a", "b", 4)], 6);
      expect(workspaceHelp(tight, offset("1 m"))).toEqual({ state: "conflict", requested: 1, requirements: ["Keep a and b apart"] });
      const wall = { ...box("b", 0), size: { width: 6, height: 1, depth: 1 } };
      expect(workspaceHelp(scene([box("a", 0, 3), wall], [], 6), offset("1 m", { anchor: "b", direction: "above", observer: null, measure: "clear-gap" }))).toBeNull();
      expect(workspaceHelp(scene([{ ...box("a", 0, 3), locked: true }, wall], [], 6), offset("5 m"))).toEqual({ state: "locked" });
    });
  });
  describe("a size of a tilted object, whose centre moves along a line", () => {
    const tilted = (rules: unknown[], others: Scene["objects"] = [], rotation = { x: 0, y: 0, z: 30 }, venue = 24) =>
      scene([{ ...box("a", 0), position: { x: 0, y: 1, z: 0 }, rotation }, ...others], rules, venue);
    const size = (axis: "width" | "depth" | "height", value: number): WorkspaceAction => ({ kind: "resize", axis, mode: "absolute", target: "a", quantity: quantity(`${value} m`) });
    it("offers a height whose centre is far enough away", () => {
      // The centre rises by cos(30°)/2 = 0.433 m for each metre of height, and b is right above it.
      const above = { ...box("b", 0), position: { x: 0, y: 6, z: 0 }, size: { width: 0.2, height: 0.2, depth: 0.2 } };
      const s = tilted([apart("clear", "a", "b", 4)], [above]), [closest] = offered(s, size("height", 5));
      expect(closest).toBeCloseTo(1 + 1 / (Math.cos(Math.PI / 6) / 2), 2);
      expect(workspacePlan(s, size("height", closest)).state).toBe("ready");
      expect(workspacePlan(s, size("height", closest + 0.002)).state).toBe("blocked");
    });
    it("says no size fits when only the boundary is in the way", () => {
      expect(workspaceHelp(tilted([wide("a", 0.1)], [], { x: 0, y: 0, z: 30 }, 0.4), size("depth", 2))).toEqual({ state: "no-room" });
    });
    it("agrees with trying every 5 cm in random scenes", () => {
      let seed = 11;
      const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647, cm = (from: number, to: number) => Math.round((from + next() * (to - from)) * 20) / 20;
      const seen: Record<string, number> = {};
      for (let round = 0; round < 90; round++) {
        const axis = (["width", "depth", "height"] as const)[round % 3];
        const others = [{ ...box("b", cm(-3, 3), cm(-2, 2), 0.5), position: { x: cm(-2, 2), y: cm(2.5, 6), z: cm(-1, 1) } }];
        const rules = [apart("clear", "a", "b", cm(1, 5)), ...(round % 2 ? [wide("a", cm(0.5, 2))] : [])];
        const s = tilted(rules, others, { x: cm(-40, 40), y: cm(0, 90), z: cm(10, 60) }, cm(3, 9));
        const passes = (value: number) => workspacePlan(s, size(axis, value)).state === "ready";
        const grid = Array.from({ length: 200 }, (_, i) => (i + 1) * 5 / 100).filter(passes), asked = cm(0.3, 9), help = workspaceHelp(s, size(axis, asked));
        if (!help) continue;
        seen[help.state] = (seen[help.state] ?? 0) + 1;
        if (help.state === "alternatives") {
          for (const a of help.alternatives) expect(passes(a.after), JSON.stringify([round, a.after])).toBe(true);
          if (grid.length) expect(Math.min(...help.alternatives.map(a => Math.abs(a.after - asked))), `round ${round}`).toBeLessThanOrEqual(Math.min(...grid.map(v => Math.abs(v - asked))) + 0.0011);
        } else if (help.state !== "keep-current") expect(grid, `round ${round}: ${help.state}`).toEqual([]);
      }
      expect(seen.alternatives).toBeGreaterThan(15);
      expect((seen.conflict ?? 0) + (seen["in-the-way"] ?? 0)).toBeGreaterThan(5);
    });
  });
  it("records each value it checked, with the rule, the objects and the measurements", () => {
    const tried: TriedValue[] = [];
    workspaceHelp(pair, moveX("2 m"), tried);
    const rule = { ruleId: "clear", rule: "minimum-centre-distance", requirement: "Keep a and b apart", objectIds: ["a", "b"], required: 3, unit: "m" };
    expect(tried).toEqual([
      { value: 2, passes: false, rules: [{ ...rule, actual: 2, status: "violated" }], other: [] },
      { value: 1, passes: true, rules: [{ ...rule, actual: 3, status: "satisfied" }], other: [] },
      { value: 7, passes: true, rules: [{ ...rule, actual: 3, status: "satisfied" }], other: [] },
    ]);
    // A refusal that is not a requirement is kept apart, and nothing is recorded where nothing was searched.
    const clash: TriedValue[] = [], locked: TriedValue[] = [], held = structuredClone(pair);
    workspaceHelp(scene([box("a", 0), box("b", 4)], []), moveX("3.5 m"), clash);
    expect(clash[0]).toMatchObject({ value: 3.5, passes: false, rules: [], other: [expect.stringContaining("overlap")] });
    held.objects[0].locked = true;
    workspaceHelp(held, moveX("2 m"), locked);
    expect(locked).toEqual([]);
  });
  it("agrees with trying every 5 cm in random crowded scenes", () => {
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647, cm = (from: number, to: number) => Math.round((from + next() * (to - from)) * 20) / 20;
    const seen: Record<string, number> = {};
    for (let round = 0; round < 120; round++) {
      // Side by side with gaps, some too narrow for a 1 m box; they never overlap each other.
      const others: Scene["objects"] = [];
      for (let edge = cm(-4, -2); others.length < 4;) {
        const wide = cm(0.5, 1.5);
        if (edge + wide > 4) break;
        others.push(box(`o${others.length}`, edge + wide / 2, cm(-0.4, 0.4), wide));
        edge = edge + wide + cm(0, 1.6);
      }
      const rules = round % 3 ? [apart("clear", "a", "o0", cm(0.5, 3))] : [];
      const s = scene([box("a", 0, round % 2 ? 0 : 0.5), ...others], rules, 8);
      const action = (value: number): WorkspaceAction => round % 4 < 2 ? moveX(`${value} m`) : width(`${value} m`);
      const passes = (value: number) => workspacePlan(s, action(value)).state === "ready";
      const grid = Array.from({ length: 161 }, (_, i) => Math.round((round % 4 < 2 ? i * 5 - 400 : i * 5 + 5)) / 100).filter(passes);
      const asked = round % 4 < 2 ? cm(-3, 3) : cm(1.1, 6), help = workspaceHelp(s, action(asked));
      if (!help) continue;
      seen[help.state] = (seen[help.state] ?? 0) + 1;
      if (help.state === "alternatives") {
        const near = Math.min(...help.alternatives.map(a => Math.abs(a.after - asked)));
        for (const a of help.alternatives) expect(passes(a.after), JSON.stringify([round, a.after])).toBe(true);
        if (grid.length) expect(near, `round ${round}`).toBeLessThanOrEqual(Math.min(...grid.map(v => Math.abs(v - asked))) + 0.0011);
      } else if (help.state === "in-the-way" || help.state === "conflict") expect(grid, `round ${round}`).toEqual([]);
    }
    expect(seen.alternatives).toBeGreaterThan(30);
    expect(seen["in-the-way"]).toBeGreaterThan(10);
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
