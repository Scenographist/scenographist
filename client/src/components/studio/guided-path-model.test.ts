import { describe, expect, it } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import type { Take } from "@shared/takes";
import { baseTake, changedObject, changeLabel, changesBetween, contentKey, nextStep, otherChanges, readPath, versionsOf, wallVolume, writePath } from "./guided-path-model";

const object = (id: string, over: Partial<SceneObject> = {}): SceneObject => ({ id, name: id, parentId: null, group: "set", role: "", kind: "box", params: {}, position: { x: 0, y: 1, z: 3 }, size: { width: 3, height: 2, depth: 0.1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact", ...over }) as SceneObject;
const frame = object("frame", { kind: "wall" }), opening = (width: number) => object("opening", { kind: "opening", parentId: "frame", params: { type: "window" }, size: { width, height: 1.5, depth: 0.1 } });
const scene = (width: number, settings = {}) => ({ objects: [frame, opening(width)], bounds: { width: 20, height: 6, depth: 12 }, settings }) as unknown as Scene;
const take = (number: number, snapshot: Scene, parentTakeId: string | null = null) => ({ id: `t${number}`, number, name: `Take ${number}`, parentTakeId, snapshot }) as Take;

describe("the guided path", () => {
  it("takes the open scene for B: its own take while unchanged, and not kept yet after an edit", () => {
    const one = take(1, scene(2)), two = take(2, scene(2.2), "t1"), takes = [two, one], camera = { position: [1, 1, 1], target: [0, 0, 0] };
    const from = (width: number, currentTakeId: string) => scene(width, { takes: { currentTakeId, approvedTakeId: null, camera } });
    expect(versionsOf(from(2.2, "t2"), takes, baseTake(from(2.2, "t2"), takes))).toEqual({ a: one, b: two });
    // A take made elsewhere, not in this list yet: no guess at another.
    expect(baseTake(from(2.2, "t3"), takes)).toBeNull();
    expect(versionsOf(scene(2.4), takes, two)).toEqual({ a: two, b: null });
    // One take and no change: nothing to compare.
    expect(versionsOf(scene(2), [one], one)).toBeNull();
    // Working from a restored first take, not from the newest.
    const back = from(2.3, "t1");
    expect(baseTake(back, takes)).toBe(one);
    expect(versionsOf(back, takes, one)).toEqual({ a: one, b: null });
  });
  it("lists every change, also one too small for one decimal", () => {
    expect(changesBetween(scene(2), scene(2))).toEqual([]);
    expect(changesBetween(scene(2), scene(2.01))).toMatchObject([{ kind: "resized", id: "opening" }]);
    const more = scene(2);
    more.objects = [{ ...frame, position: { ...frame.position, x: 1 }, notes: "seen" } as SceneObject, object("bench")];
    expect(changesBetween(scene(2), more).map((c) => `${c.kind} ${c.id}`)).toEqual(["moved frame", "other frame", "added bench", "removed opening"]);
    expect(changedObject(changesBetween(scene(2), scene(2.2)))?.id).toBe("opening");
    expect(changeLabel(changedObject(changesBetween(scene(2), scene(2.2))))).toBe("Opening");
    expect(changeLabel(null)).toBe("Change");
  });
  it("gives the volume left in a wall, and none it cannot sum plainly", () => {
    expect(wallVolume(scene(2), "frame")).toBeCloseTo(0.3, 9);
    expect(wallVolume(scene(2.2), "frame")).toBeCloseTo(0.27, 9);
    expect(wallVolume(scene(3.4), "frame")).toBeNull();
    const off = scene(2);
    off.objects[1] = { ...opening(2), position: { x: 0, y: 1, z: 3.4 } } as SceneObject;
    expect(wallVolume(off, "frame")).toBeNull();
    const two = scene(2);
    two.objects.push({ ...opening(1), id: "other" } as SceneObject);
    expect(wallVolume(two, "frame")).toBeNull();
  });
  it("names what changed beside the objects", () => {
    const none = { size: false, rooms: false, settings: false };
    expect(otherChanges(scene(2, { takes: { any: 1 } }), scene(2))).toEqual(none);
    expect(otherChanges(scene(2), { ...scene(2), bounds: { width: 24, height: 6, depth: 12 } })).toEqual({ ...none, size: true });
    expect(otherChanges(scene(2), scene(2, { "lens-arch": { units: "imperial" } }))).toEqual({ ...none, settings: true });
  });
  it("is the same version after somebody accepted an assumed size", () => {
    const marks = (accepted?: string[]) => ({ "assumed-sizes": { version: 1, parts: [{ ids: ["frame"], assumed: { width: 3 }, accepted }] } });
    const one = take(1, scene(2)), two = take(2, scene(2.2, marks()), "t1"), now = scene(2.2, marks(["width"]));
    expect(versionsOf(now, [two, one], two)).toEqual({ a: one, b: two });
    expect(contentKey(now)).toBe(contentKey(two.snapshot as Scene));
    expect(otherChanges(two.snapshot as Scene, now)).toEqual({ size: false, rooms: false, settings: false });
  });
  it("remembers the steps for one content only, and survives what it cannot read", () => {
    const kept = new Map<string, string>(), storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const now = contentKey(scene(2.2));
    writePath("s", { content: now, done: ["compare"], last: "visit" }, storage);
    expect(readPath("s", now, storage)).toEqual({ content: now, done: ["compare"], last: "visit" });
    expect(readPath("s", contentKey(scene(2.21)), storage)).toBeNull();
    // Keeping a take changes only the take pointers: the path goes on.
    expect(contentKey(scene(2.2, { takes: { currentTakeId: "t9" } }))).toBe(now);
    kept.set("scenographist.guided-path.s", "{");
    expect(readPath("s", now, storage)).toBeNull();
    expect(readPath("s", now, undefined)).toBeNull();
    expect(nextStep(["change", "compare"])).toBe("visit");
    expect(nextStep(["change", "compare", "visit"])).toBe("handoff");
  });
});
