import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { cableWarning, placeCable, placeEquipment, placeHoist } from "../../shared/equipment/catalogue";
import { cableScheduleCsv } from "../../shared/equipment/cable-schedule";
import { cableRuns, cableTotals, hoistLines, trussTubes, tubeRadius } from "../../shared/equipment/rigging";
import { MARK_EQUIPMENT } from "../../shared/equipment/kinds";
import type { CableParams, HoistParams } from "../../shared/equipment/schema";
import { colliders } from "../../shared/lens/games/collision";
import { carryMounted } from "../../shared/lens/stage/mounting";
import { applyOps, kindRegistry, validateScene, type Scene, type SceneObject } from "../../shared/scene";
import { parseCsv } from "../services/export/csv";
import { drawnObjects } from "../services/export/geometry";
import { planPackage, loadExtras } from "../services/export/manifest";
import "../services/export/contributors";
import { obj } from "./lens-helpers";

const scene = (...objects: SceneObject[]): Scene => ({ id: "s", projectId: "p", title: "Rig", discipline: "stage", revision: 1, settings: {}, bounds: { width: 14, depth: 10, height: 8 }, objects });
const at = (id: string, x: number, y: number, z: number, over: Partial<SceneObject> = {}) => obj(id, { kind: "box", name: id, position: { x, y, z }, size: { width: 1, height: 1, depth: 1 }, ...over });
const cable = (id: string, fromId: string | null, toId: string | null, over: Partial<CableParams> = {}, more: Partial<SceneObject> = {}) =>
  at(id, 0, 0.075, 0, { kind: "cable", params: { version: 1, type: "power", fromId, toId, level: 0, bend: false, allowance: 1, ...over }, ...more });
const point = (id: string, x: number, y: number, z: number) => at(id, x, y, z, { kind: "rigging_point", params: { version: 1 } });
const hoist = (pointIds: string[], loadId: string | null, y = 4) => at("h", 0, y, 0, { kind: "hoist", params: { version: 1, type: "electric hoist", pointIds, loadId } satisfies HoistParams });

describe("truss lattice (#1151)", () => {
  it("fills the object's size exactly, and joins every chord", () => {
    for (const [type, section, size] of [
      ["straight", "square", { width: 6, height: 0.3, depth: 0.3 }], ["straight", "triangle", { width: 3, height: 0.4, depth: 0.5 }], ["tower", "square", { width: 0.3, height: 5, depth: 0.4 }],
      ["tower", "flat", { width: 0.3, height: 5, depth: 0.05 }], ["corner", "square", { width: 0.3, height: 0.3, depth: 0.3 }],
    ] as const) {
      const tubes = trussTubes(size, { type, section }), r = tubeRadius(size), ends = tubes.flat();
      for (const [axis, extent] of [["x", size.width], ["y", size.height], ["z", size.depth]] as const) {
        const most = Math.max(...ends.map((p) => Math.abs(p[axis]))) + r;
        // A flat section is one tube thick, so it need not fill its third direction.
        if (section === "flat" && axis === "z") expect(most).toBeLessThanOrEqual(extent / 2 + 1e-9); else expect(most, `${type} ${section} ${axis}`).toBeCloseTo(extent / 2, 9);
      }
      for (const [a, b] of tubes) expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeGreaterThan(0.01);
      const key = (p: { x: number; y: number; z: number }) => [p.x, p.y, p.z].map((v) => v.toFixed(6)).join();
      const seen = new Set([key(tubes[0][0])]);
      // A diagonal may meet a chord part way, so chords count as joined through their end plates.
      for (let grew = true; grew; ) { grew = false; for (const [a, b] of tubes) if (seen.has(key(a)) !== seen.has(key(b))) { seen.add(key(a)); seen.add(key(b)); grew = true; } }
      const corners = ends.filter((p) => Math.abs(Math.abs(type === "tower" ? p.y : p.x) + r - (type === "tower" ? size.height : size.width) / 2) < 1e-9);
      expect(corners.every((p) => seen.has(key(p)))).toBe(true);
    }
    // 6 m of 0.3 m square: 4 chords, 2 end plates of 4, and 24 diagonals on each of 4 faces (5.95 / 0.25).
    expect(trussTubes({ width: 6, height: 0.3, depth: 0.3 }, { type: "straight", section: "square" })).toHaveLength(4 + 8 + 24 * 4);
  });
  it("still carries the lights hung on a straight truss", () => {
    const bar = at("t", 0, 5, 0, { kind: "lighting_position", size: { width: 6, height: 0.3, depth: 0.3 }, params: { type: "truss", label: "T1", length: 6, height: 5 } });
    const light = at("f", -2, 4.75, 0, { kind: "fixture", params: { type: "profile", mode: "generic", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "", positionId: "t", offset: 1, focus: { x: 0, y: 0, z: 0 }, beamAngle: 26 } });
    const s = scene(bar, light), moved = applyOps(s, carryMounted(s, [{ type: "move", id: "t", position: { x: 1, y: 6, z: -2 } }]));
    expect(moved.objects.find((o) => o.id === "f")!.position).toEqual({ x: -1, y: 5.75, z: -2 });
  });
});
describe("hoists (#1151)", () => {
  it("measures a 3-4-5 bridle, its lean and angle, and the drop to the load", () => {
    const h = hoistLines(scene(point("a", -3, 8, 0), point("b", 3, 8, 0), at("load", 0.2, 2, 0, { size: { width: 0.2, height: 1, depth: 1 } }), hoist(["a", "b"], "load")), hoist(["a", "b"], "load"))!;
    expect(h.legs.map((l) => l.length)).toEqual([5, 5]);
    h.legs.forEach((l) => expect(l.lean).toBeCloseTo(36.8699, 4));
    expect(h.spread).toBeCloseTo(73.7398, 4);
    // Nearest place on the load: 0.1 m aside, 1.5 m down.
    expect(h.load!.at).toMatchObject({ x: 0.1, y: 2.5, z: 0 });
    expect(h.load!.aside).toBeCloseTo(0.1, 9);
    expect(h.load!.length).toBeCloseTo(Math.hypot(0.1, 1.5), 9);
    expect(h.missing).toEqual([]);
  });
  it("names what is gone, and never hangs from something that is not a point", () => {
    const h = hoist(["a", "box"], "gone");
    expect(hoistLines(scene(at("box", 0, 8, 0), h), h)).toMatchObject({ legs: [], spread: null, load: null, missing: ["a", "box", "gone"] });
    expect(kindRegistry.get("hoist")!.params.safeParse({ version: 1, type: "dead hang", pointIds: ["a", "a"], loadId: null }).success).toBe(false);
  });
  it("goes over the selected object with a point above it, in one batch", () => {
    const s = scene(at("deck", 2, 1, -1)), next = applyOps(s, placeHoist(s, "deck", "h", "p").map((object) => ({ type: "add", object })));
    expect(validateScene(next)).toEqual([]);
    const h = hoistLines(next, next.objects.find((o) => o.id === "h")!)!;
    expect(h.legs).toMatchObject([{ pointId: "p", lean: 0, length: 6 }]);
    expect(h.load).toMatchObject({ objectId: "deck", aside: 0, length: 0.5 });
    expect(placeHoist(s, null, "h", "p")).toHaveLength(1);
  });
});
describe("cables (#1151)", () => {
  const a = at("a", 0, 1, 0), b = at("b", 3, 2, 4);
  it("measures floor, straight and bent runs", () => {
    const run = (over: Partial<CableParams>, more: Partial<SceneObject> = {}) => cableRuns(scene(a, b, cable("c", "a", "b", over, more)))[0];
    expect(run({})).toMatchObject({ drawn: 1 + 5 + 2, length: 9, problems: [] });
    expect(run({ level: null, allowance: 0 }).length).toBeCloseTo(Math.sqrt(26), 9);
    // Through (3, 0): 1 down, 3 along, 4 across, 2 up. The handle's own height is not used on a level route.
    expect(run({ bend: true }, { position: { x: 3, y: 0.5, z: 0 } }).drawn).toBe(10);
    // Already at the level: no zero-length pieces.
    expect(run({ level: 1 }).path).toHaveLength(3);
  });
  it("says what is wrong with a connection instead of giving it a length", () => {
    const runs = cableRuns(scene(a, b, cable("c1", "a", null), cable("c2", "gone", "b"), cable("c3", "a", "a"), cable("c4", "c1", "b")));
    expect(runs.map((r) => r.length)).toEqual([null, null, null, null]);
    expect(runs.map((r) => r.problems)).toEqual([["No end chosen"], ["Its start is no longer in the scene"], ["Starts and ends at the same object"], ["Its start is no longer in the scene"]]);
    expect(cableTotals(runs)).toEqual([{ type: "power", count: 4, length: 0, unmeasured: 4 }]);
  });
  it("finds power loops and full distros, and leaves data rings alone", () => {
    const distro = at("a", 0, 1, 0, { kind: "distribution", name: "Distro", params: { version: 1, type: "power distro", outlets: 1, figures: { basis: "generic", reference: "" } } }), c = at("c", 0, 1, 5);
    const ring = (type: CableParams["type"]) => cableRuns(scene(distro, b, c, cable("1", "a", "b", { type }), cable("2", "b", "c", { type }), cable("3", "a", "c", { type }))).map((r) => r.problems);
    expect(ring("power")).toEqual([[], [], ["Closes a loop of power cables", "Distro has 1 outlet and this is cable 2 from it"]]);
    expect(ring("data")).toEqual([[], [], []]);
  });
  it("follows an end that moves, and joins the two selected objects", () => {
    const s = scene(a, b), next = applyOps(s, [{ type: "add", object: placeCable(s, "cable-audio", "c", ["a", "b"]) }]);
    expect(validateScene(next)).toEqual([]);
    expect(cableRuns(next)[0]).toMatchObject({ type: "audio", fromId: "a", toId: "b", length: 9 });
    expect(cableRuns(applyOps(next, [{ type: "move", id: "b", position: { x: 6, y: 2, z: 8 } }]))[0].drawn).toBe(13);
  });
  it("writes rows, totals and planning-only wording, and makes formulas harmless", () => {
    const text = cableScheduleCsv(scene(a, b, cable("c1", "a", "b", {}, { name: "=1+1" }), cable("c2", "a", "b", { type: "data", allowance: 0 }), cable("c3", "=x", null), cable("c4", "a", "b", {}, { visible: false })), "Take 1");
    const [header, ...rows] = parseCsv(text), get = (r: string[], k: string) => r[header.indexOf(k)];
    expect(rows.map((r) => [get(r, "Row"), get(r, "Type"), get(r, "Total length (m)"), get(r, "Unmeasured cables")])).toEqual([["cable", "power", "9", ""], ["cable", "data", "8", ""], ["cable", "power", "", ""], ["total", "data", "8", "0"], ["total", "power", "9", "1"]]);
    expect(rows.every((r) => get(r, "Basis").startsWith("For planning only. Not a rigging, structural or electrical check."))).toBe(true);
    expect(rows.flat().filter((c) => /^[=+@]/.test(c))).toEqual([]);
  });
  it("adds the schedule only to a scene with cables, and draws no cable box anywhere", async () => {
    const pack = async (s: Scene) => planPackage(s, "stage", await loadExtras({ env, userId: "u", sceneId: s.id, scene: s, options: {} } as never, "stage")), without = await pack(scene(a, b)), s = scene(a, b, cable("c", "a", "b")), withCable = await pack(s);
    expect(without.files.some((f) => f.path.startsWith("rigging/"))).toBe(false);
    expect(without.targets.some((t) => t.id.endsWith("-cables"))).toBe(false);
    expect(withCable.files.map((f) => f.path)).toContain("rigging/cable-schedule.csv");
    expect(withCable.targets.some((t) => t.id === "stage-cables")).toBe(true);
    expect(withCable.warnings).toContain(cableWarning(s));
    expect(drawnObjects(s).map((o) => o.id)).toEqual(["a", "b"]);
    expect(colliders(scene(cable("c", "a", "b"), point("p", 0, 0, 0)).objects)).toEqual([]);
    // Written out in collision.ts, so a new marking kind has to be added there too.
    for (const kind of MARK_EQUIPMENT) expect(colliders([{ ...a, kind } as SceneObject]), kind).toEqual([]);
  });
});
