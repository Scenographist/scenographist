import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { heldOutBriefs } from "../../evals/corpus/heldout";
import { stageBriefs } from "../../evals/corpus/stage-briefs";
import { rulesPredict } from "../../shared/corpus/evaluate";
import { recipeSchema, sceneOf } from "../../shared/corpus/example";
import { TYPED_EQUIPMENT } from "../../shared/equipment/kinds";
import { PLACEABLE, pinPlacement, placeComponent, placeInputSchema, type PlaceInput } from "../../shared/equipment/place";
import { imageOn, sceneThrows } from "../../shared/equipment/projection";
import { rotate } from "../../shared/lens/geometry";
import { isSeated } from "../../shared/lens/stage/mounting";
import { applyOps, validateScene, type Scene, type SceneObject } from "../../shared/scene";
import { obj } from "./lens-helpers";

const empty = (objects: SceneObject[] = []): Scene => ({ id: "s", projectId: "p", title: "S", discipline: "stage", revision: 1, settings: {}, bounds: { width: 12, depth: 10, height: 7 }, objects });
const put = (scene: Scene, input: PlaceInput, id = input.type) => applyOps(scene, [{ type: "add", object: placeComponent(scene, input, id) }]);
const get = (scene: Scene, id: string) => scene.objects.find((o) => o.id === id)!;
const surface = (over: Partial<SceneObject> = {}) => obj("screen", { kind: "projection_surface", name: "Screen", group: "set", position: { x: 1, y: 3, z: -4 }, size: { width: 4, height: 2.25, depth: 0.03 }, params: { version: 1, type: "screen", projection: "front" }, ...over });

describe("placing one component (#1154)", () => {
  it("adds every component with settings the scene accepts, and gives the same piece again from its pinned call", () => {
    const seen = new Set<string>();
    for (const type of PLACEABLE) {
      const scene = put(empty(), { type: "lighting-bar" }, "bar"), next = put(scene, { type }, "new"), added = get(next, "new");
      expect(validateScene(next), type).toEqual([]);
      seen.add(added.kind);
      const { provenance: _p, ...input } = added, pinned = pinPlacement({ type }, input);
      expect(placeInputSchema.safeParse(JSON.parse(JSON.stringify(pinned))).success, type).toBe(true);
      expect(placeComponent(scene, pinned, "new"), type).toEqual(input);
    }
    for (const kind of [...TYPED_EQUIPMENT, "lighting_position", "fixture", "seating_block", "masking", "led_wall", "camera"]) expect(seen, kind).toContain(kind);
  });
  it.each([["front", 0], ["front", 35], ["rear", 0], ["rear", -120], ["both", 90]] as const)("puts a projector where its image fills a %s surface turned %i°", (projection, turn) => {
    for (const size of [{ width: 4, height: 2.25, depth: 0.03 }, { width: 6, height: 2, depth: 0.03 }]) {
      const scene = put({ ...empty([surface({ rotation: { x: 0, y: turn, z: 0 }, size, params: { version: 1, type: "screen", projection } })]), bounds: { width: 40, depth: 40, height: 10 } }, { type: "projector" }, "p");
      const image = imageOn(sceneThrows(scene).get("p")!, get(scene, "p"), get(scene, "screen"))!;
      expect(image.landed).toBeCloseTo(1, 3);
      expect(image.suits).toBe(true);
      expect(image.keystone!.horizontal).toBeCloseTo(1, 6);
      expect(Math.min(size.width - image.outline!.bottom, size.height - image.outline!.left)).toBeCloseTo(0, 6);
    }
  });
  it("puts left on the audience's left, and turns an audience and a speaker to what they face", () => {
    const scene = put(put(empty([surface()]), { type: "speaker-point", side: "left" }, "l"), { type: "speaker-point", side: "right" }, "r");
    expect(get(scene, "l").position.x).toBeCloseTo(-5.8, 9);
    expect(get(scene, "r").position.x).toBeCloseTo(5.8, 9);
    const at = { x: 6, y: 1, z: 3 }, to = get(scene, "screen").position, long = Math.hypot(to.x - at.x, to.z - at.z);
    for (const [type, front] of [["seating", -1], ["standing-area", -1], ["camera", -1], ["speaker-fill", 1]] as const) {
      const o = get(put(scene, { type, on: "screen", position: at }, "x"), "x"), looks = rotate({ x: 0, y: 0, z: front }, o.rotation);
      expect((looks.x * (to.x - at.x) + looks.z * (to.z - at.z)) / long, type).toBeCloseTo(1, 9);
    }
  });
  it("keeps a bar's saved height and length with its place and size", () => {
    const o = placeComponent(empty(), { type: "truss", position: { x: 0, y: 4, z: 1 }, size: { width: 6, depth: 0.3, height: 0.3 } }, "t");
    expect(o.params).toMatchObject({ type: "truss", length: 6, height: 4 });
  });
  it("joins a cable to both ends and hangs a hoist over its load", () => {
    const scene = put(put(put(empty(), { type: "truss" }, "t"), { type: "distro" }, "d"), { type: "hoist", on: "t" }, "h");
    expect(get(scene, "h")).toMatchObject({ params: { loadId: "t" } });
    expect(get(scene, "h").position.y).toBeCloseTo(get(scene, "t").position.y + 0.65, 9);
    expect(get(put(scene, { type: "cable-power", on: "d", to: "h" }, "c"), "c").params).toMatchObject({ fromId: "d", toId: "h" });
  });
  it.each<[PlaceInput, RegExp]>([
    [{ type: "light-wash" }, /Add one first/],
    [{ type: "light-wash", on: "screen" }, /not a lighting bar/],
    [{ type: "light-wash", on: "bar", along: 13 }, /12\.00 m long/],
    [{ type: "light-wash", on: "bar", position: { x: 0, y: 1, z: 0 } }, /distance along it/],
    [{ type: "projector", on: "bar" }, /not a projection surface/],
    [{ type: "projector", on: "tilted" }, /is tilted/],
    [{ type: "projector", on: "gone" }, /Object not found: gone/],
    [{ type: "seating", side: "left" }, /takes a side/],
    [{ type: "seating", size: { width: 1, depth: 1, height: 1 } }, /in the Inspector/],
    [{ type: "distro", to: "bar" }, /second end/],
    [{ type: "cable-data", on: "bar", to: "bar" }, /two different ends/],
    [{ type: "lighting-bar", position: { x: 0, y: 0, z: 0 } }, /above the floor/],
    [{ type: "distro", on: "bar" }, /Give a position instead/],
  ])("refuses %j and says why", (input, reason) => {
    const scene = empty([surface(), { ...surface({ rotation: { x: 20, y: 0, z: 0 }, position: { x: -3, y: 3, z: 2 } }), id: "tilted" }]);
    const known = input.type === "light-wash" && !input.on ? scene : put(scene, { type: "lighting-bar" }, "bar");
    expect(() => placeComponent(known, input, "x")).toThrow(reason);
  });
});

describe("stage briefs, with no model (#1154)", () => {
  it("covers each area", () => {
    expect(new Set(stageBriefs.map((b) => b.area))).toEqual(new Set(["sound", "projection", "lighting", "screens", "rigging"]));
    // Separate from the held-out briefs, which no rule may be fitted to.
    expect(stageBriefs.filter((b) => heldOutBriefs.some((h) => h.id === b.id || h.brief === b.brief))).toEqual([]);
  });
  it.each(stageBriefs.map((b) => [b.id, b] as const))("%s becomes typed equipment, laid out", (_id, b) => {
    const { recipe } = rulesPredict({ brief: b.brief, discipline: "stage" }), scene = sceneOf(recipeSchema.parse(recipe));
    const kinds: Record<string, number> = {};
    for (const o of scene.objects) kinds[o.kind] = (kinds[o.kind] ?? 0) + 1;
    expect(kinds).toEqual(b.kinds);
    expect(validateScene(scene)).toEqual([]);
    const of = (kind: string) => scene.objects.filter((o) => o.kind === kind);
    const bars = of("lighting_position");
    for (const f of of("fixture")) {
      const p = f.params as { positionId: string; offset: number }, bar = bars.find((o) => o.id === p.positionId)!;
      expect(isSeated(bar, f)).toBe(true);
      expect(p.offset).toBeLessThanOrEqual(bar.size.width);
    }
    expect(new Set(of("fixture").map((f) => (f.params as { offset: number }).offset)).size).toBe(of("fixture").length);
    for (const o of of("projector")) expect(Math.max(...of("projection_surface").map((s) => imageOn(sceneThrows(scene).get(o.id)!, o, s)?.landed ?? 0))).toBeGreaterThan(0.99);
    const pair = of("loudspeaker").filter((o) => / [12]$/.test(o.name)).slice(0, 2);
    if (pair.length) expect(pair[0].position.x).toBeCloseTo(-pair[1].position.x, 9);
    for (const o of [...of("seating_block"), ...of("standing_area")]) expect(o.position.z - o.size.depth / 2).toBeGreaterThan(scene.bounds.depth / 2);
    for (const o of of("hoist")) expect(o.params.loadId).toBe(bars[0].id);
  });
});
