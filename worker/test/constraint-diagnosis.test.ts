import { describe, expect, it } from "vitest";
import { diagnose, prepareRepair, problemFromScene, recheck, type Diagnosis, type Field, type Freedom, type Problem, type Rule } from "../../shared/constraint-diagnosis";
import { applyOps, validateScene, type Scene } from "../../shared/scene";
import { json, requestAs } from "./helpers";
import { edit, getScene } from "./scene-fixtures";
import { input, obj, sceneFor } from "./lens-helpers";

const m = 1_000_000;
const box = (id: string, over: Partial<Record<Field, number | null>> = {}, locked = false) =>
  ({ id, locked, values: { x: 0, y: m, z: 0, width: m, height: 2 * m, depth: m, ...over } });
const free = (object: string, field: Field, min: number, max: number): Freedom => ({ object, field, min, max });
const gap = (id: string, a: string, b: string, min: number | null, max: number | null = null): Rule =>
  ({ id, requirement: `REQ-${id}`, kind: "gap", objects: [a, b], axis: "x", min, max });
const size = (id: string, object: string, min: number | null, max: number | null = null): Rule =>
  ({ id, requirement: `REQ-${id}`, kind: "size", object, size: "width", min, max });
const of = <S extends Diagnosis["state"]>(d: Diagnosis, state: S) => {
  expect(d.state).toBe(state);
  return d as Extract<Diagnosis, { state: S }>;
};

// A doorway between two walls with a plinth beside it. The plinth starts 0.6 m from the wall.
const doorway = (locked: boolean): Problem => ({
  objects: [box("wall", { x: -m, width: 200_000 }, true), box("plinth", { x: 200_000 }, locked)],
  rules: [gap("route", "wall", "plinth", 1_200_000)],
  freedoms: locked ? [] : [free("plinth", "x", -3 * m, 3 * m)],
});

describe("states stay apart (#556)", () => {
  it("names the rule, requirement, units, measurement and objects, and the least repair", () => {
    const d = of(diagnose(doorway(false)), "feasible");
    expect(d.violated).toEqual(["route"]);
    expect(d.current[0]).toEqual({
      ruleId: "route", requirement: "REQ-route", kind: "gap", objectIds: ["wall", "plinth"], unit: "µm",
      required: { min: 1_200_000, max: null }, actual: [600_000], satisfied: false,
    });
    expect(d.repairs).toHaveLength(1);
    expect(d.repairs[0]).toMatchObject({ least: true, changes: [{ object: "plinth", field: "x", from: 200_000, to: 800_000 }] });
    expect(d.repairs[0].rules[0]).toMatchObject({ actual: [1_200_000], satisfied: true });
  });
  it("reports a missing dimension as unknown, never as zero", () => {
    const p = doorway(false);
    p.objects[1].values.width = null;
    expect(of(diagnose(p), "unknown").missing).toEqual([{ object: "plinth", field: "width", ruleIds: ["route"] }]);
  });
  it("ignores a missing dimension no rule needs", () => {
    const p = doorway(false);
    p.objects[1].values.depth = null;
    of(diagnose(p), "feasible");
  });
  it.each([
    ["inconsistent-bounds", (p: Problem) => { p.rules[0].min = 2; p.rules[0].max = 1; }],
    ["no-bound", (p: Problem) => { p.rules[0].min = null; }],
    ["unknown-object", (p: Problem) => { p.rules.push(size("x", "ghost", 1)); }],
    ["same-object", (p: Problem) => { p.rules.push(gap("x", "wall", "wall", 1)); }],
    ["duplicate-rule", (p: Problem) => { p.rules.push(p.rules[0]); }],
    ["locked-object", (p: Problem) => { p.freedoms.push(free("wall", "x", -m, m)); }],
    ["outside-freedom", (p: Problem) => { p.freedoms[0].min = m; }],
    ["non-positive-size", (p: Problem) => { p.freedoms.push(free("plinth", "width", 0, m)); }],
    ["malformed", (p: Problem) => { p.rules[0].min = 0.5; }],
  ])("reports %s as invalid input", (code, change) => {
    const p = structuredClone(doorway(false));
    change(p);
    expect(of(diagnose(p), "invalid").issues.map((i) => i.code)).toContain(code);
  });
  it("proves an infeasible lock and names it", () => {
    const d = of(diagnose(doorway(true)), "infeasible");
    expect(d).toMatchObject({ conflict: ["route"], conflictMinimal: true, lockedObjects: ["wall", "plinth"] });
  });
  it("leaves bystanders out of a conflict", () => {
    const p = doorway(false);
    p.objects.push(box("lamp", { x: 5 * m }));
    p.rules.push(size("lamp-size", "lamp", m), { id: "stay", requirement: "REQ-stay", kind: "within", object: "plinth", axis: "x", min: -m, max: m });
    const d = of(diagnose(p), "infeasible");
    expect(d.conflict.sort()).toEqual(["route", "stay"]);
    expect(d.lockedObjects).toEqual(["wall"]);
  });
  it("calls an exhausted budget inconclusive, not infeasible", () => {
    const both = doorway(false);
    both.rules.push({ id: "stay", requirement: "R", kind: "within", object: "plinth", axis: "x", min: -m, max: m });
    of(diagnose(both, 1), "inconclusive");
    of(diagnose(both), "infeasible");
  });
  it("keeps a valid answer found before the budget ends, but does not call it least", () => {
    const d = of(diagnose(doorway(false), 1), "feasible");
    expect(d.repairs[0].least).toBe(false);
    expect(d.repairs[0].rules.every((r) => r.satisfied)).toBe(true);
  });
});

describe("candidate repairs (#556)", () => {
  // Widening the opening pushes it into the clearance on its other side.
  const tight = (): Problem => ({
    objects: [box("opening", { x: 0, width: 800_000 }), box("rail", { x: 1_000_000, width: 200_000 }, true)],
    rules: [size("clear-width", "opening", 1_200_000), gap("rail-gap", "opening", "rail", 400_000)],
    freedoms: [free("opening", "width", 600_000, 2 * m), free("opening", "x", -2 * m, 2 * m)],
  });
  it("never offers a width that breaks the other clearance", () => {
    const p = tight();
    const naive = recheck(p, [{ object: "opening", field: "width", from: 800_000, to: 1_200_000 }]);
    expect(naive.map((r) => r.satisfied)).toEqual([true, false]);
    const d = of(diagnose(p), "feasible");
    expect(d.repairs).toHaveLength(1);
    expect(d.repairs[0].changes).toEqual([
      { object: "opening", field: "width", from: 800_000, to: 1_200_000 },
      { object: "opening", field: "x", from: 0, to: -100_000 },
    ]);
    expect(d.repairs[0].rules.every((r) => r.satisfied)).toBe(true);
  });
  it("lists every alternative of the smallest size with its own recheck", () => {
    const p = doorway(false);
    p.freedoms.push(free("plinth", "width", 100_000, 2 * m));
    p.objects[1].values.width = 1_300_000;
    const d = of(diagnose(p), "feasible");
    expect(d.repairs.map((r) => r.changes.map((c) => c.field))).toEqual([["x"]]);
    p.objects.push(box("bench", { x: 10 * m }));
    p.rules = [gap("apart", "plinth", "bench", 9 * m)];
    p.freedoms = [free("plinth", "x", -3 * m, 3 * m), free("bench", "x", 5 * m, 20 * m)];
    const two = of(diagnose(p), "feasible");
    expect(two.repairs.map((r) => r.changes[0].object).sort()).toEqual(["bench", "plinth"]);
    expect(two.repairs.every((r) => r.rules.length === 1 && r.rules[0].satisfied)).toBe(true);
  });
  it("needs both ends when neither may move far enough alone", () => {
    const p: Problem = {
      objects: [box("a", { x: 0 }), box("b", { x: 2 * m })],
      rules: [{ id: "apart", requirement: "R", kind: "centre-distance", objects: ["a", "b"], min: 5 * m, max: null }],
      freedoms: [free("a", "x", -2 * m, 2 * m), free("b", "x", 0, 4 * m)],
    };
    const d = of(diagnose(p), "feasible");
    expect(d.repairs[0].changes).toHaveLength(2);
    expect(d.repairs[0].changes.reduce((n, c) => n + Math.abs(c.to - c.from), 0)).toBe(3 * m);
  });
});

/** Written apart from the solver: tries every whole value, and measures each rule from box edges. */
function enumerate(p: Problem) {
  const at = new Map(p.objects.map((o) => [o.id, { ...o.values } as Record<Field, number>]));
  const holds = (r: Rule) => {
    const inside = (v: number) => (r.min === null || v >= r.min) && (r.max === null || v <= r.max);
    if (r.kind === "size") return inside(at.get(r.object)![r.size]);
    const extent = (o: string, axis: "x" | "y" | "z") => {
      const v = at.get(o)!, s = axis === "x" ? v.width : axis === "y" ? v.height : v.depth;
      return [v[axis] - s / 2, v[axis] + s / 2];
    };
    if (r.kind === "within") { const [lo, hi] = extent(r.object, r.axis); return (r.min === null || lo >= r.min) && (r.max === null || hi <= r.max); }
    const [a, b] = r.objects;
    if (r.kind === "gap") {
      const [a0, a1] = extent(a, r.axis), [b0, b1] = extent(b, r.axis);
      return inside(at.get(a)![r.axis] < at.get(b)![r.axis] ? b0 - a1 : a0 - b1);
    }
    const p1 = at.get(a)!, p2 = at.get(b)!, squared = (p1.x - p2.x) ** 2 + (p1.y - p2.y) ** 2 + (p1.z - p2.z) ** 2;
    return (r.min === null || squared >= r.min ** 2) && (r.max === null || squared <= r.max ** 2);
  };
  let fewest = Infinity, least = Infinity;
  const walk = (i: number, moved: number, cost: number) => {
    if (i === p.freedoms.length) {
      if (p.rules.every(holds) && (moved < fewest || (moved === fewest && cost < least))) { fewest = moved; least = cost; }
      return;
    }
    const f = p.freedoms[i], v = at.get(f.object)!, start = v[f.field];
    for (let n = f.min; n <= f.max; n++) { v[f.field] = n; walk(i + 1, moved + (n === start ? 0 : 1), cost + Math.abs(n - start)); }
    v[f.field] = start;
  };
  walk(0, 0, 0);
  return { fewest, least };
}

it("agrees with an independent enumerator on 3,000 small problems (#556)", () => {
  let seed = 556;
  const pick = (lo: number, hi: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return lo + Math.floor((seed / 2 ** 32) * (hi - lo + 1));
  };
  const seen = { now: 0, repaired: 0, infeasible: 0 };
  const sizes: Field[] = ["width", "height", "depth"];
  for (let n = 0; n < 3000; n++) {
    const ids = ["a", "b", "c"];
    const objects = ids.map((id) => ({ id, locked: false, values: { x: pick(-6, 6), y: pick(-2, 2), z: pick(-3, 3), width: pick(1, 4), height: pick(1, 4), depth: pick(1, 4) } }));
    const rules = Array.from({ length: pick(1, 4) }, (_, i): Rule => {
      const a = ids[pick(0, 2)], b = ids.filter((x) => x !== a)[pick(0, 1)], axis = (["x", "x", "z"] as const)[pick(0, 2)];
      const min = pick(0, 7), base = { id: `r${i}`, requirement: "R", min, max: pick(0, 2) ? null : min + pick(0, 3) };
      switch (pick(0, 3)) {
        case 0: return { ...base, kind: "size", object: a, size: sizes[pick(0, 2)] as "width" };
        case 1: return { ...base, kind: "gap", objects: [a, b], axis };
        case 2: return { ...base, kind: "centre-distance", objects: [a, b] };
        default: return { ...base, kind: "within", object: a, axis, min: -pick(3, 7), max: pick(0, 7) };
      }
    });
    const freedoms: Freedom[] = [];
    for (let k = pick(0, 3); k > 0; k--) {
      const o = objects[pick(0, 2)], field = (["x", "z", "width"] as const)[pick(0, 2)], v = o.values[field];
      if (!freedoms.some((f) => f.object === o.id && f.field === field)) freedoms.push(free(o.id, field, field === "width" ? 1 : v - pick(0, 5), v + pick(0, 5)));
    }
    const p: Problem = { objects, rules, freedoms }, truth = enumerate(p), d = diagnose(p);
    if (truth.fewest === Infinity) { expect(d.state, JSON.stringify(p)).toBe("infeasible"); seen.infeasible++; continue; }
    const got = of(d, "feasible");
    if (truth.fewest === 0) { expect(got.violated).toEqual([]); seen.now++; continue; }
    seen.repaired++;
    expect(got.repairs.length).toBeGreaterThan(0);
    expect(got.repairs[0].changes.length, JSON.stringify(p)).toBe(truth.fewest);
    if (truth.fewest === 1) expect(got.repairs[0].changes.reduce((c, x) => c + Math.abs(x.to - x.from), 0), JSON.stringify(p)).toBe(truth.least);
  }
  // Every kind of answer has to turn up for the agreement to mean anything.
  expect(Math.min(...Object.values(seen))).toBeGreaterThan(100);
});

describe("one undoable edit (#556)", () => {
  const rules = [gap("route", "wall", "plinth", 1_200_000)];
  const freedoms = [free("plinth", "x", -5 * m, 5 * m)];
  const scene = (): Scene => ({
    id: "s", projectId: "p", title: "Doorway", discipline: "stage", revision: 4, settings: {}, bounds: { width: 24, depth: 18, height: 12 },
    objects: [obj("wall", { position: { x: -1, y: 0.5, z: 0 }, locked: true }), obj("plinth", { position: { x: 0.5, y: 0.5, z: 0 } }), obj("lamp", { position: { x: 0.5, y: 0.5, z: 3 } })],
  });
  const repairOf = (s: Scene) => of(diagnose(problemFromScene(s, rules, freedoms)), "feasible").repairs[0];

  it("rechecks against the current scene and leaves everything else alone", () => {
    const s = scene(), r = prepareRepair(s, rules, freedoms, repairOf(s));
    if (!r.ok) throw new Error(r.detail);
    expect(r).toMatchObject({ baseRevision: 4, ops: [{ type: "move", id: "plinth", position: { x: 1.2, y: 0.5, z: 0 } }] });
    const next = applyOps(s, r.ops);
    expect(next.objects.filter((o) => o.id !== "plinth")).toEqual(s.objects.filter((o) => o.id !== "plinth"));
  });
  it("refuses once the changed value has moved", () => {
    const s = scene(), repair = repairOf(s);
    s.objects[1].position.x = 0.6;
    expect(prepareRepair(s, rules, freedoms, repair)).toMatchObject({ ok: false, reason: "stale" });
  });
  it("refuses once another object the rules depend on has moved", () => {
    const s = scene(), repair = repairOf(s);
    s.objects[0].position.x = -0.5;
    expect(prepareRepair(s, rules, freedoms, repair)).toMatchObject({ ok: false, reason: "breaks-rule", rules: [{ ruleId: "route", satisfied: false }] });
  });
  it("still applies after an unrelated edit, at the new revision", () => {
    const s = scene(), repair = repairOf(s);
    s.objects[2].position.z = 4; s.revision = 5;
    expect(prepareRepair(s, rules, freedoms, repair)).toMatchObject({ ok: true, baseRevision: 5 });
  });
  it("refuses once the object is locked, or the whole structure is", () => {
    const s = scene(), repair = repairOf(s), all = scene();
    s.objects[1].locked = true;
    expect(prepareRepair(s, rules, freedoms, repair).ok).toBe(false);
    all.settings.blockout = { structureLocked: true, centreLine: 0, settingLine: 0, northAngle: 0 };
    expect(prepareRepair(all, rules, freedoms, repair).ok).toBe(false);
    expect(of(diagnose(problemFromScene(all, rules, freedoms)), "invalid").issues.map((i) => i.code)).toEqual(["locked-object"]);
  });
  it("refuses a repair the scene's own checks reject", () => {
    const s = scene(), repair = repairOf(s);
    s.objects.push(obj("crate", { position: { x: 1.5, y: 0.5, z: 0 } }));
    s.objects = s.objects.map((o) => (o.id === "crate" ? { ...o, position: { x: 1.9, y: 0.5, z: 0 } } : o));
    expect(validateScene(s)).toEqual([]);
    expect(prepareRepair(s, rules, freedoms, repair)).toMatchObject({ ok: false, reason: "scene" });
  });
  it("refuses a value outside what the designer allowed", () => {
    const s = scene();
    expect(prepareRepair(s, rules, freedoms, { changes: [{ object: "plinth", field: "x", from: 500_000, to: 9 * m }] })).toMatchObject({ ok: false, reason: "invalid" });
    expect(prepareRepair(s, rules, freedoms, { changes: [{ object: "lamp", field: "x", from: 500_000, to: m }] })).toMatchObject({ ok: false, reason: "invalid" });
  });
  it("treats a turned object's size as unknown rather than using the wrong box", () => {
    const s = scene();
    s.objects[1].rotation.y = 30;
    expect(of(diagnose(problemFromScene(s, rules, freedoms)), "unknown").missing).toEqual([{ object: "plinth", field: "width", ruleIds: ["route"] }]);
  });

  it("commits one batch through the real scene route, and a stale one is refused", async () => {
    const made = await sceneFor("diagnosis@example.com", "stage"), { user } = made, id = made.scene.id;
    expect((await edit(user, id, [
      { type: "add", object: input("wall", { position: { x: -1, y: 0.5, z: 0 }, locked: true }) },
      { type: "add", object: input("plinth", { position: { x: 0.5, y: 0.5, z: 0 } }) },
    ])).status).toBe(200);
    const live = await getScene(user, id), prepared = prepareRepair(live, rules, freedoms, repairOf(live));
    if (!prepared.ok) throw new Error(prepared.detail);
    const post = () => requestAs(user, `/api/scenes/${id}/ops`, json("POST", { baseRevision: prepared.baseRevision, ops: prepared.ops }));
    expect((await post()).status).toBe(200);
    const after = await getScene(user, id);
    expect(after.revision).toBe(live.revision + 1);
    expect(after.objects.find((o) => o.id === "plinth")!.position.x).toBe(1.2);
    expect((await post()).status).toBe(409);
  });
});
