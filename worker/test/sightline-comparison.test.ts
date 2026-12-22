import { describe, expect, it } from "vitest";
import { applyOps, type Scene } from "../../shared/scene";
import { add, rotate } from "../../shared/lens/geometry";
import { compareSightlines, sightlineStateFromTake, type SightlineSampleSet, type SightlineState } from "../../shared/lens/experience/sightline-comparison";
import { analyzeJourneys } from "../../shared/lens/experience/journeys";
import { newExperience } from "../../shared/lens/experience/saved";

const origin = { x: 0, y: 0, z: 0 };
const blank: Scene = {
  id: "exhibition", projectId: "project", title: "Sightline fixture", discipline: "stage",
  bounds: { width: 20, height: 8, depth: 20 }, revision: 0, settings: {}, objects: [],
};
const samples: SightlineSampleSet = {
  id: "scn-r4-two-visits-15",
  visits: [
    { id: "on-axis", eye: { x: 0, y: 1.2, z: -2 }, intent: "conceal" },
    { id: "offset", eye: { x: 0.5, y: 1.2, z: -2 }, intent: "reveal" },
  ],
  targets: [-1.6, -0.8, 0, 0.8, 1.6].flatMap(x => [0.5, 1, 1.5].map(y => ({
    id: `x${x}-y${y}`, point: { x, y, z: 2 },
  }))),
};

function take(variant: "A" | "B"): SightlineState {
  const half = variant === "A" ? 1 : 1.1;
  return {
    sceneId: "exhibition", revision: variant === "A" ? 4 : 5, takeId: variant, blockers: [],
    frame: {
      id: "display", position: { x: 0, y: 1, z: 0 }, rotation: origin,
      size: { width: 3, height: 2, depth: 0.1 },
      aperture: { left: -half, right: half, bottom: -0.75, top: 0.75 },
    },
  };
}

describe("the #543 display frame", () => {
  it("finds the exact three revealed samples and preserves the authored visit intent", () => {
    // At z=+0.05 the offset rays to x=1.6 reach x=0.5 + (1.6-0.5)*2.05/4 = 1.06375.
    // Their other coordinates lie in the aperture's vertical range at both faces.
    const a = take("A"), b = take("B");
    const result = compareSightlines(a, b, samples);
    expect(result.before.frameVolumeM3).toBeCloseTo(0.300, 12);
    expect(result.after.frameVolumeM3).toBeCloseTo(0.270, 12);
    expect(result.before.visits.map(v => v.visible)).toEqual([15, 12]);
    expect(result.after.visits.map(v => v.visible)).toEqual([15, 15]);
    expect(result.changes).toEqual([
      { visitId: "on-axis", targets: [] },
      { visitId: "offset", targets: [0.5, 1, 1.5].map(y => ({ id: `x1.6-y${y}`, before: "blocked", after: "visible" })) },
    ]);
    expect(result.before.visits[0].intent).toBe("conceal");
    expect(result.before.visits[1].results.at(-1)?.firstHit).toMatchObject({ id: "display", geometry: "display-frame" });
    expect(compareSightlines(b, a, samples).after).toEqual(result.before);
  });

  it("detects a ray grazing either face even when the other face is inside", () => {
    for (const side of [-1, 1]) {
      const state = take("A");
      const ray = {
        id: "face-contact",
        visits: [{ id: "single", eye: { x: side > 0 ? 0.46875 : 1.46875, y: 1, z: -2 }, intent: "reveal" as const }],
        targets: [{ id: "edge", point: { x: side > 0 ? 1.46875 : 0.46875, y: 1, z: 2 } }],
      };
      // Use binary fractions for a contact at the exact face and avoid evaluating a rounded decimal contact.
      state.frame.size.depth = 0.25;
      expect(compareSightlines(state, state, ray).before.visits[0].results[0].result).toBe("blocked");
      ray.visits[0].eye.x -= 1e-7;
      ray.targets[0].point.x -= 1e-7;
      expect(compareSightlines(state, state, ray).before.visits[0].results[0].result).toBe("visible");
    }
  });

  it("reports a temporary blocker before an aperture and a separate unknown bounded obstruction", () => {
    const b = take("B");
    b.blockers = [{
      id: "temporary-barrier", geometry: "authored-box", position: { x: 0, y: 1, z: -1 },
      rotation: origin, size: { width: 4, height: 2, depth: 0.25 },
    }];
    const result = compareSightlines(take("A"), b, samples);
    expect(result.after.visits.map(v => v.visible)).toEqual([0, 0]);
    const middle = result.after.visits[0].results.find(r => r.targetId === "x0-y1")!;
    expect(middle.firstHit?.id).toBe("temporary-barrier");
    expect(middle.firstHit?.distanceM).toBeCloseTo(Math.hypot(4, 0.2) * 0.875 / 4, 8);
    b.blockers[0].geometry = "unknown-with-bounds";
    expect(compareSightlines(take("A"), b, samples).after.visits[0].results.every(r => r.result === "unknown")).toBe(true);
  });

  it("rechecks the independent visitor route and caption approach after moving a barrier", () => {
    const base = blank;
    const initial = applyOps(base, [{
      type: "add", object: {
        id: "barrier", name: "Temporary barrier", group: "set", role: "prop", kind: "box", params: {},
        parentId: null, position: { x: 0, y: 1, z: -1 }, rotation: origin,
        size: { width: 4, height: 2, depth: 0.25 }, status: "blockout", visible: true, locked: false,
        asset: null, material: null, notes: null,
      },
    }]);
    const moved = applyOps(initial, [{ type: "move", id: "barrier", position: { x: 4, y: 1, z: -1 } }]);
    const plan = newExperience(base, "experiential");
    plan.routes = [["visitor", 2.5], ["caption", 3]].map(([id, x]) => ({
      id: String(id), name: String(id), points: [{ x: Number(x), z: -2 }, { x: Number(x), z: 0 }],
      targetWidthM: 1, assumedSpeedMps: null, waypointIds: [`${id}-1`, `${id}-2`],
      segmentIds: [`${id}-segment`], zoneIds: [], stopIds: [],
    }));
    const oldRoutes = analyzeJourneys(plan, initial).routes;
    expect(oldRoutes[0].conflicts[0]).toMatchObject({ clearanceM: 0.5, corridorIntersects: false });
    expect(oldRoutes[1].conflicts).toEqual([]);
    expect(analyzeJourneys(plan, moved).routes.map(r => r.conflicts[0])).toEqual([
      expect.objectContaining({ clearanceM: 0, centrelineIntersects: true }),
      expect.objectContaining({ clearanceM: 0, centrelineIntersects: true }),
    ]);
    const a = take("A"), b = take("B");
    a.blockers = initial.objects.map(o => ({ ...o, geometry: "authored-box" }));
    b.blockers = moved.objects.map(o => ({ ...o, geometry: "authored-box" }));
    const result = compareSightlines(a, b, samples);
    expect(result.before.visits[0].visible).toBe(0);
    expect(result.after.visits[0].visible).toBe(15);
  });

  it("reads the actual resize from immutable scene snapshots and can reopen the earlier take", () => {
    const a = applyOps(blank, [{
      type: "add", object: {
        id: "display", name: "Display", parentId: null,
        group: "set", role: "", kind: "wall", params: {}, position: { x: 0, y: 1, z: 0 }, rotation: origin,
        size: { width: 3, height: 2, depth: 0.1 }, status: "blockout", visible: true, locked: false,
        asset: null, material: null, notes: null,
      },
    }, {
      type: "add", object: {
        id: "aperture", name: "Display aperture", parentId: "display",
        group: "set", role: "", kind: "opening", params: { type: "window" }, position: { x: 0, y: 1, z: 0 }, rotation: origin,
        size: { width: 2, height: 1.5, depth: 0.1 }, status: "blockout", visible: true, locked: false,
        asset: null, material: null, notes: null,
      },
    }]);
    const b = applyOps(a, [{ type: "resize", id: "aperture", size: { width: 2.2, height: 1.5, depth: 0.1 } }]);
    const refs = { frameId: "display", apertureId: "aperture", blockerIds: [] };
    const result = compareSightlines(sightlineStateFromTake(a, "A", refs), sightlineStateFromTake(b, "B", refs), samples);
    expect(result.before.visits.map(v => v.visible)).toEqual([15, 12]);
    expect(result.after.visits.map(v => v.visible)).toEqual([15, 15]);
    expect(sightlineStateFromTake(a, "A", refs).frame.aperture.right).toBe(1);
    expect(() => sightlineStateFromTake(applyOps(b, [
      { type: "resize", id: "aperture", size: { width: 2.2, height: 1.5, depth: 0.04 } },
    ]), "short opening", refs)).toThrow(/full thickness/);
  });

  it("keeps the verdicts when the whole fixture is rotated and translated in world space", () => {
    const rotation = { x: 0, y: 90, z: 0 }, translation = { x: 5, y: 2, z: -7 };
    const place = (p: typeof origin) => add(rotate(p, rotation), translation);
    const states = [take("A"), take("B")] as const;
    for (const state of states) {
      state.frame.position = place(state.frame.position);
      state.frame.rotation = rotation;
    }
    const moved = {
      ...samples,
      visits: samples.visits.map(v => ({ ...v, eye: place(v.eye) })),
      targets: samples.targets.map(v => ({ ...v, point: place(v.point) })),
    };
    expect(compareSightlines(...states, moved).changes).toEqual(compareSightlines(take("A"), take("B"), samples).changes);
  });

  it("refuses invalid apertures, inconsistent source identity and duplicate samples", () => {
    const b = take("B");
    b.frame.aperture.right = Infinity;
    expect(() => compareSightlines(take("A"), b, samples)).toThrow(/strictly within/);
    expect(() => compareSightlines(take("A"), { ...take("B"), sceneId: "different" }, samples)).toThrow(/same authored display/);
    expect(() => compareSightlines(take("A"), take("B"), { ...samples, targets: [samples.targets[0], samples.targets[0]] })).toThrow(/repeated target/);
  });
});
