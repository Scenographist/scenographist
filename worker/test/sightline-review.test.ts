import { describe, expect, it } from "vitest";
import { applyOps, type Scene } from "../../shared/scene";
import { columnsReversed, displayPairs, gridTargets, reviewSightlines, startingSetup } from "../../shared/lens/experience/sightline-review";
import { barrier, sightlineBounds, sightlineFixture, sightlineObject, widenAperture } from "../../tests/fixtures/experience/sightline-review";

const empty: Scene = {
  id: "scene", projectId: "project", title: "Sightlines", discipline: "stage", bounds: sightlineBounds,
  revision: 0, settings: {}, objects: [],
};
const a = applyOps(empty, sightlineFixture()), b = applyOps(a, [widenAperture]);
const pair = displayPairs(a, b)[0];
const run = (after: Scene, before = a, setup = startingSetup(before, pair)) =>
  reviewSightlines({ id: "A", snapshot: before }, { id: "B", snapshot: after }, pair, setup);
const counts = (review: ReturnType<typeof run>) =>
  [review.comparison.before, review.comparison.after].map(side => side.visits.map(visit => visit.visible));

describe("sightline review of two takes", () => {
  it("starts from the #543 eyes and targets and finds the same three changed points", () => {
    const setup = startingSetup(a, pair);
    expect(setup.visits.map(visit => visit.eye)).toEqual([{ x: 0, y: 1.2, z: -2 }, { x: 0.5, y: 1.2, z: -2 }]);
    const review = run(b);
    expect(counts(review)).toEqual([[15, 12], [15, 15]]);
    expect(review.comparison.changes[0].targets).toEqual([]);
    const changed = review.comparison.changes[1].targets.map(change => review.targets.find(target => target.id === change.id)!.point);
    expect(changed.map(point => [point.x, point.y, point.z])).toEqual([
      [expect.closeTo(1.6, 9), 1.5, 2], [expect.closeTo(1.6, 9), 1, 2], [expect.closeTo(1.6, 9), 0.5, 2],
    ]);
    expect(review.comparison.before.frameVolumeM3).toBeCloseTo(0.3, 12);
    expect(review.comparison.after.frameVolumeM3).toBeCloseTo(0.27, 12);
  });

  it("finds a barrier by itself and checks the visitor route separately", () => {
    const blocked = run(applyOps(b, [barrier]));
    expect(counts(blocked)[1]).toEqual([0, 0]);
    expect(blocked.comparison.after.visits[0].results.every(row => row.firstHit?.id === "barrier")).toBe(true);
    expect(blocked.routes[0].after?.blockedBy).toEqual([]);
    const moved = run(applyOps(b, [barrier, { type: "move", id: "barrier", position: { x: 4, y: 1, z: -1 } }]));
    expect(counts(moved)[1]).toEqual([15, 15]);
    expect(moved.routes[0].before?.blockedBy).toEqual([]);
    expect(moved.routes[0].after?.blockedBy).toEqual(["barrier"]);
  });

  it("ignores hidden objects, lights and volumes", () => {
    const same = applyOps(b, [barrier, { type: "add", object: sightlineObject("haze", { kind: "volume", params: {}, position: { x: 0, y: 1, z: 1 } }) }]);
    same.objects.find(object => object.id === "barrier")!.visible = false;
    expect(counts(run(same))[1]).toEqual([15, 15]);
  });

  it("keeps a second wall unknown when it has its own opening", () => {
    const wall = sightlineObject("back", { kind: "wall", position: { x: 0, y: 1, z: 1 }, size: { width: 8, height: 2, depth: 0.1 } });
    const solid = applyOps(b, [{ type: "add", object: wall }]);
    expect(run(solid).comparison.after.visits[0].results.every(row => row.result === "blocked")).toBe(true);
    const pierced = applyOps(solid, [{ type: "add", object: sightlineObject("back-window", {
      kind: "opening", parentId: "back", params: { type: "window" }, position: { x: 0, y: 1, z: 1 }, size: { width: 1, height: 1, depth: 0.1 },
    }) }]);
    expect(run(pierced).comparison.after.visits[0].results.every(row => row.result === "unknown")).toBe(true);
  });

  it("refuses a display wall with a second opening instead of calling it solid", () => {
    const second = applyOps(b, [{ type: "add", object: sightlineObject("second", {
      kind: "opening", parentId: "display", params: { type: "window" }, position: { x: -1.3, y: 1, z: 0 }, size: { width: 0.1, height: 0.5, depth: 0.1 },
    }) }]);
    expect(() => run(second)).toThrow(/another visible opening/);
  });

  it("offers only window openings that exist in both takes", () => {
    const door = structuredClone(b);
    door.objects.find(object => object.id === "aperture")!.params = { type: "door" };
    expect(displayPairs(door, door)).toEqual([]);
    expect(displayPairs(a, empty)).toEqual([]);
    expect(pair).toEqual({ frameId: "display", apertureId: "aperture", label: "Display wall · Viewing window" });
  });

  it("orders columns for the viewer's side and refuses an unusable grid", () => {
    const { grid } = startingSetup(a, pair);
    expect(columnsReversed(a, pair, grid, { x: 0, y: 1, z: -2 })).toBe(true);
    expect(columnsReversed(a, pair, { ...grid, behindM: -2 }, { x: 0, y: 1, z: 2 })).toBe(false);
    expect(gridTargets(a, pair, { ...grid, columns: 1, rows: 1 })[0].point).toEqual({ x: 0, y: 1, z: 2 });
    expect(() => gridTargets(a, pair, { ...grid, columns: 0 })).toThrow(/1 to 9/);
    expect(() => gridTargets(a, pair, { ...grid, behindM: NaN })).toThrow(/finite/);
  });

  it("reads the takes without changing them", () => {
    const frozen = structuredClone([a, b]);
    run(b);
    expect([a, b]).toEqual(frozen);
  });
});
