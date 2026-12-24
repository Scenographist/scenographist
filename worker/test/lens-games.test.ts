import { beforeEach, describe, expect, it } from "vitest";
import { resetDatabase, registerUser, requestAs } from "./helpers";
import { input, obj, ops, read, sceneFor } from "./lens-helpers";
import {
  coverClass,
  eyeLineOfSight,
  jobTriangleCounts,
  kitPieces,
  objectBudgets,
  lineOfSight,
  lodTriangleCounts,
  pathTrace,
  playerMetrics,
  slopeAngle,
  snapPosition,
} from "../../shared/lens/games/metrics";
import { colliders, stepCapsule } from "../../shared/lens/games/collision";
import { areaSummary, observerVisibility, routeSegments } from "../../shared/lens/games/metrics";
import { defaultGamesSettings as m } from "../../shared/lens/games/schema";
import { newWorldObject } from "../../shared/world";
import type { SceneObject } from "../../shared/scene";

const door = (id: string, width: number, height = 2.1) =>
  obj(id, { kind: "opening", params: { type: "door" }, size: { width, depth: 0.2, height }, position: { x: 0, y: height / 2, z: 0 } });
const platform = (id: string, x: number, width = 4) =>
  obj(id, { position: { x, y: 1.5, z: 0 }, size: { width, depth: 4, height: 3 } });

describe("player metrics", () => {
  it("flags a 0.8 m doorway and passes a 1.0 × 2.1 m one", () => {
    const v = playerMetrics([door("narrow", 0.8), door("ok", 1.0)], m);
    expect(v).toHaveLength(1);
    expect(v[0].kind).toBe("narrow-door");
    expect(v[0].objectIds).toEqual(["narrow"]);
    expect(v[0].measured).toBeCloseTo(0.8, 9);
    expect(v[0].message).toContain("0.80 m");
  });
  it("flags a low doorway", () => {
    expect(playerMetrics([door("low", 1.2, 1.9)], m)[0].kind).toBe("low-door");
  });
  it("flags a 4.0 m gap and passes a 3.0 m gap with the default 3.5 m jump", () => {
    const wide = playerMetrics([platform("a", -4), platform("b", 4)], m);
    expect(wide.map((v) => v.kind)).toEqual(["gap-too-wide"]);
    expect(wide[0].measured).toBeCloseTo(4, 9);
    expect(playerMetrics([platform("a", -3.5), platform("b", 3.5)], m)).toEqual([]);
  });
  it("changing the jump distance changes the flags", () => {
    expect(playerMetrics([platform("a", -4), platform("b", 4)], { ...m, jumpDistance: 4.5 })).toEqual([]);
  });
  it("flags a lone platform above the jump, unless a lower surface is a step up", () => {
    const lone = playerMetrics([platform("ledge", 0)], m);
    expect(lone.map((v) => [v.kind, v.objectIds])).toEqual([["gap-too-high", ["ledge"]]]);
    expect(lone[0].measured).toBeCloseTo(3, 9);
    const ledge = obj("ledge", { position: { x: 0, y: 1, z: 0 }, size: { width: 4, depth: 4, height: 2 } });
    const crate = obj("crate", { position: { x: 3, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 } });
    expect(playerMetrics([ledge], m).map((v) => v.kind)).toEqual(["gap-too-high"]);
    expect(playerMetrics([ledge, crate], m)).toEqual([]);
  });
  it("a platform reached by a ramp is not flagged", () => {
    const ramp = obj("ramp", { kind: "ramp", position: { x: 0, y: 1.5, z: 4 }, size: { width: 2, depth: 4, height: 3 } });
    expect(playerMetrics([platform("a", 0), ramp, platform("far", 20)], m).some((v) => v.objectIds[0] === "a")).toBe(false);
  });
});

describe("collision", () => {
  it("one box collider per primitive at its size; generated objects visual only", () => {
    const wall = obj("wall", { kind: "wall", size: { width: 4, depth: 0.2, height: 3 }, position: { x: 0, y: 1.5, z: 0 } });
    const gen = obj("gen", { provenance: "visual only", asset: "users/u/models/j.glb", size: { width: 1, depth: 1, height: 2 } });
    const list = colliders([wall, gen, door("d", 1), obj("fig", { kind: "figure" })]);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ objectId: "wall", shape: "box", size: wall.size, visualOnly: false });
    expect(list[1]).toMatchObject({ objectId: "gen", visualOnly: true, size: gen.size });
  });
  it("a world's footprint box is not a collider: sight lines and walk mode inside it ignore it (#12)", () => {
    const world = { ...newWorldObject("scan", { width: 20, depth: 12, height: 8 }), provenance: "visual only" } as SceneObject;
    const wall = obj("wall", { position: { x: 0, y: 1.5, z: 0 }, size: { width: 0.2, depth: 4, height: 3 } });
    expect(colliders([world, wall]).map((c) => c.objectId)).toEqual(["wall"]);
    expect(lineOfSight({ x: -3, y: 1.6, z: 3 }, { x: 3, y: 1.6, z: 3 }, [world, wall])).toEqual({ clear: true, blockers: [] });
    expect(lineOfSight({ x: -3, y: 1.6, z: 0 }, { x: 3, y: 1.6, z: 0 }, [world, wall])).toEqual({ clear: false, blockers: ["wall"] });
    // Feet stay on the floor inside the world instead of rising to its 8 m top.
    expect(stepCapsule({ x: -3, y: 0, z: 3 }, { x: 0.5, z: 0 }, colliders([world]), m)).toEqual({ x: -2.5, y: 0, z: 3 });
  });
  it("walk mode steps onto a low step and stops at a wall", () => {
    const step = obj("step", { position: { x: 1, y: 0.2, z: 0 }, size: { width: 1, depth: 2, height: 0.4 } });
    const wall = obj("wall", { position: { x: 3, y: 1.5, z: 0 }, size: { width: 0.2, depth: 4, height: 3 } });
    const list = colliders([step, wall]);
    let p = { x: 0, y: 0, z: 0 };
    p = stepCapsule(p, { x: 0.8, z: 0 }, list, m);
    expect(p.y).toBeCloseTo(0.4, 9);
    p = stepCapsule(p, { x: 1, z: 0 }, list, m);
    expect(p.x).toBeCloseTo(1.8, 9);
    const before = p;
    p = stepCapsule(p, { x: 1.0, z: 0 }, list, m);
    expect(p).toEqual(before);
  });
  it("a fast move cannot cross a wall, however thin or turned", () => {
    for (const depth of [0.2, 0.01, 0.001])
      for (const yaw of [0, 30]) {
        const wall = obj("wall", { position: { x: 0, y: 1.5, z: -3 }, rotation: { x: 0, y: yaw, z: 0 }, size: { width: 6, depth, height: 3 } });
        const start = { x: 0, y: 0, z: 0 };
        for (const length of [4, 10, 100]) expect(stepCapsule(start, { x: 0, z: -length }, colliders([wall]), m)).toBe(start);
        expect(stepCapsule(start, { x: 8, z: 0 }, colliders([wall]), m)).toEqual({ x: 8, y: 0, z: 0 });
      }
  });
  it("a turned wall blocks its own thickness, and a gap in it lets the player through", () => {
    for (const yaw of [0, 30, 37, 45, 60, 90, 135, -120]) {
      const t = (yaw * Math.PI) / 180;
      // Scene point for a distance along the wall and one across it, worked out here, not by the module under test.
      const at = (along: number, across: number) => ({ x: 3 + along * Math.cos(t) + across * Math.sin(t), y: 0, z: -2 - along * Math.sin(t) + across * Math.cos(t) });
      const half = (id: string, along: number) => obj(id, { kind: "wall", rotation: { x: 0, y: yaw, z: 0 }, size: { width: 2, depth: 0.2, height: 3 }, position: { ...at(along, 0), y: 1.5 } });
      const list = colliders([half("left", -1.5), half("right", 1.5)]); // a 1 m gap in the middle
      const go = (along: number, from: number, to: number, steps: number) => {
        let p = at(along, from);
        const a = at(along, from), b = at(along, to);
        for (let i = 0; i < steps; i++) p = stepCapsule(p, { x: (b.x - a.x) / steps, z: (b.z - a.z) / steps }, list, m);
        // Distance still on the starting side, measured across the wall.
        return (p.x - 3) * Math.sin(t) + (p.z + 2) * Math.cos(t);
      };
      for (const steps of [1, 7, 60]) {
        expect(go(0, -2, 2, steps), `through the gap at ${yaw}°`).toBeCloseTo(2, 9);
        for (const along of [-1.5, 1.5]) expect(go(along, -2, 2, steps), `into the wall at ${yaw}°`).toBeLessThanOrEqual(-0.1 - m.capsuleRadius + 1e-9);
      }
      // Beside the wall, within the square that encloses it when it is turned.
      expect(go(-1.5, -1.2, -0.6, 6)).toBeCloseTo(-0.6, 9);
    }
  });
  it("a player exactly against a wall can step away and slide along it, but not go in", () => {
    let held = 0, entered = 0;
    for (let x = -300; x <= 300; x++) {
      const wall = colliders([obj("wall", { position: { x: x / 100, y: 1.5, z: 0 }, size: { width: 0.1, depth: 4, height: 3 } })]);
      for (const side of [-1, 1]) {
        const p = { x: (x + side * (5 + m.capsuleRadius * 100)) / 100, y: 0, z: 0 };
        if (stepCapsule(p, { x: side * 0.05, z: 0 }, wall, m) === p) held++;
        if (stepCapsule(p, { x: 0, z: 0.05 }, wall, m) === p) held++;
        if (stepCapsule(p, { x: -side * 0.05, z: 0 }, wall, m) !== p) entered++;
      }
    }
    expect({ held, entered }).toEqual({ held: 0, entered: 0 });
  });

  it("a wall tilted out of plumb still blocks", () => {
    const list = colliders([obj("lean", { rotation: { x: 0, y: 30, z: 10 }, size: { width: 6, depth: 0.2, height: 3 }, position: { x: 0, y: 1.5, z: -3 } })]);
    const start = { x: 0, y: 0, z: 0 };
    expect(stepCapsule(start, { x: 0, z: -10 }, list, m)).toBe(start);
  });
  it("walks under a high beam at speed, and not under a low one", () => {
    const beam = (bottom: number) => colliders([obj("beam", { position: { x: 0, y: bottom + 0.1, z: -3 }, size: { width: 6, depth: 0.2, height: 0.2 } })]);
    const start = { x: 0, y: 0, z: 0 };
    expect(stepCapsule(start, { x: 0, z: -10 }, beam(2.5), m)).toEqual({ x: 0, y: 0, z: -10 });
    expect(stepCapsule(start, { x: 0, z: -10 }, beam(1.5), m)).toBe(start);
  });
  it("walks up a ramp from its low edge at any frame rate, and down again", () => {
    const ramp = colliders([obj("ramp", { kind: "ramp", position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, depth: 4, height: 1 } })]);
    for (const n of [1, 5, 40, 240]) {
      let p = { x: 0, y: 0, z: -3 };
      for (let i = 0; i < n; i++) p = stepCapsule(p, { x: 0, z: 4.5 / n }, ramp, m);
      expect(p.z).toBeCloseTo(1.5, 9);
      expect(p.y).toBeCloseTo(0.875, 9);
      for (let i = 0; i < n; i++) p = stepCapsule(p, { x: 0, z: -4.5 / n }, ramp, m);
      expect(p.y).toBeCloseTo(0, 9);
    }
    const high = { x: 0, y: 0, z: 3 };
    expect(stepCapsule(high, { x: 0, z: -1.5 }, ramp, m)).toBe(high);
  });
});

describe("overlays, path and kit", () => {
  it("slope, line of sight and cover", () => {
    expect(slopeAngle({ kind: "ramp", size: { width: 1, depth: 1, height: 1 } })).toBeCloseTo(45, 9);
    const wall = obj("wall", { position: { x: 0, y: 1.5, z: 0 }, size: { width: 4, depth: 0.2, height: 3 } });
    expect(lineOfSight({ x: 0, y: 1.6, z: -3 }, { x: 0, y: 1.6, z: 3 }, [wall])).toEqual({ clear: false, blockers: ["wall"] });
    expect(lineOfSight({ x: 0, y: 3.5, z: -3 }, { x: 0, y: 3.5, z: 3 }, [wall]).clear).toBe(true);
    expect(coverClass({ position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 } }, m)).toBe("low");
    expect(coverClass({ position: { x: 0, y: 1, z: 0 }, size: { width: 1, depth: 1, height: 2 } }, m)).toBe("high");
    expect(coverClass({ position: { x: 0, y: 0.2, z: 0 }, size: { width: 1, depth: 1, height: 0.4 } }, m)).toBe("none");
  });
  it("path trace length and time at run speed", () => {
    const t = pathTrace([{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 4 }, { x: 3, y: 0, z: 10 }], m);
    expect(t.length).toBeCloseTo(11, 9);
    expect(t.seconds).toBeCloseTo(11 / m.runSpeed, 9);
  });
  it("groups repeated pieces into a kit and snaps to the 4 m grid", () => {
    const pieces = kitPieces([platform("a", 0), platform("b", 8), obj("c"), door("d", 1)]);
    expect(pieces[0]).toMatchObject({ count: 2, objectIds: ["a", "b"] });
    expect(pieces).toHaveLength(3);
    expect(snapPosition({ x: 5.1, y: 1, z: -2.1 }, 4)).toEqual({ x: 4, y: 1, z: -4 });
  });
  it("LOD levels lower the triangle count each step", () => {
    const counts = lodTriangleCounts(10000);
    expect(counts).toHaveLength(4);
    for (let i = 1; i < 4; i++) expect(counts[i]).toBeLessThan(counts[i - 1]);
  });
});

describe("lens-games setting", () => {
  beforeEach(resetDatabase);
  it("stores and reads back metrics and LOD keys, refuses bad values and foreign keys", async () => {
    const { user, scene } = await sceneFor("games@example.test", "game");
    expect((await ops(user, scene, [{ type: "add", object: input("crate") }])).status).toBe(200);
    const value = { ...m, jumpDistance: 4, lods: { crate: [`users/${user.id}/lods/crate-1.glb`, `users/${user.id}/lods/crate-2.glb`] } };
    expect((await ops(user, scene, [{ type: "set scene setting", key: "lens-games", value }], scene.revision + 1)).status).toBe(200);
    const back = await read(user, scene.id);
    expect(back.settings["lens-games"]).toEqual(value);
    expect((await ops(user, scene, [{ type: "set scene setting", key: "lens-games", value: { ...value, jumpDistance: -1 } }], scene.revision + 2)).status).toBe(400);
    expect((await ops(user, scene, [{ type: "set scene setting", key: "lens-games", value: { ...value, extra: 1 } }], scene.revision + 2)).status).toBe(400);
    expect((await ops(user, scene, [{ type: "set scene setting", key: "lens-games", value: { ...value, lods: { crate: ["users/someone/x.glb"] } } }], scene.revision + 2)).status).toBe(400);
    expect((await ops(user, scene, [{type:"set scene setting",key:"lens-games",value:{...value,lodSources:{crate:"users/someone/source.glb"}}}],scene.revision+2)).status).toBe(400);
  });
  it("another user's request for the scene returns 404", async () => {
    const { scene } = await sceneFor("games2@example.test", "game");
    const other = await registerUser("games-other@example.test");
    expect((await requestAs(other, `/api/scenes/${scene.id}`)).status).toBe(404);
    expect((await ops(other, scene, [{ type: "set scene setting", key: "lens-games", value: m }])).status).toBe(404);
  });
});

describe("line of sight from two plan points", () => {
  it("stands each eye on the surface below and names what blocks it", () => {
    const wall = obj("wall", { position: { x: 0, y: 1.5, z: 0 }, size: { width: 0.2, depth: 6, height: 3 } });
    const deck = obj("deck", { kind: "platform", position: { x: -4, y: 0.5, z: 0 }, size: { width: 2, depth: 2, height: 1 } });
    const blocked = eyeLineOfSight({ x: -4, z: 0 }, { x: 4, z: 0 }, [wall, deck], m.eyeHeight);
    expect(blocked.from.y).toBeCloseTo(1 + m.eyeHeight, 9);
    expect(blocked.to.y).toBeCloseTo(m.eyeHeight, 9);
    expect(blocked).toMatchObject({ clear: false, blockers: ["wall"] });
    const low = { ...wall, size: { ...wall.size, height: 1 }, position: { ...wall.position, y: 0.5 } };
    expect(eyeLineOfSight({ x: -4, z: 0 }, { x: 4, z: 0 }, [low, deck], m.eyeHeight).clear).toBe(true);
  });
});

describe("per-object budget", () => {
  const gen = (id: string) => obj(id, { asset: `users/u/models/${id}.glb`, provenance: "visual only" });
  it("uses fresh source measurements before older stored counts", () => {
    const jobs = [
      { objectId: "a", status: "succeeded", superseded: true, triangleCount: 999, createdAt: "2026-12-04T10:00:00Z" },
      { objectId: "a", status: "succeeded", superseded: false, triangleCount: 120_000, createdAt: "2026-12-04T11:00:00Z" },
      { objectId: "b", status: "failed", superseded: false, triangleCount: null, createdAt: "2026-12-04T11:00:00Z" },
    ];
    const stored = jobTriangleCounts(jobs);
    expect(Object.fromEntries(stored)).toEqual({ a: 120_000 });
    const rows = objectBudgets([gen("b"), gen("a"), gen("c"), obj("box")], 300_000, stored, new Map([["a", 150_000], ["b", 40_000]]));
    expect(rows.map((r) => [r.objectId, r.triangles, r.source, r.over])).toEqual([
      ["a", 150_000, "browser", true],
      ["b", 40_000, "browser", false],
      ["c", null, null, false],
    ]);
    expect(rows[0].share).toBe(100_000);
    expect(rows[0].provenance).toBe("visual only");
  });
});

describe("areas, routes and observer visibility", () => {
  const wall = obj("wall", { name: "Wall", position: { x: 0, y: 2, z: 0 }, size: { width: 0.4, depth: 16, height: 4 } });
  it("walkable area sums walkable tops; a steep ramp fails", () => {
    const deck = obj("deck", { kind: "platform", position: { x: 0, y: 0.2, z: 0 }, size: { width: 4, depth: 5, height: 0.4 } });
    const ramp = obj("ramp", { kind: "ramp", name: "Ramp", position: { x: 5, y: 1, z: 0 }, size: { width: 1, depth: 1, height: 2 } });
    const a = areaSummary([deck, ramp], m);
    expect(a.walkableArea).toBeCloseTo(20, 9);
    expect(a.failing).toEqual([{ id: "ramp", name: "Ramp", reason: "steep" }]);
  });
  it("a segment crossing a blocker taller than the step is flagged with its name; a low kerb is not", () => {
    const kerb = obj("kerb", { name: "Kerb", position: { x: 0, y: 0.1, z: 5 }, size: { width: 0.3, depth: 2, height: 0.2 } });
    const short = { ...wall, size: { ...wall.size, depth: 6 } };
    const r = routeSegments([{ x: -3, z: 0 }, { x: 3, z: 0 }, { x: 3, z: 5 }, { x: -3, z: 5 }], [short, kerb], m);
    expect(r.segments.map((s) => s.blockers.map((b) => b.name))).toEqual([["Wall"], [], []]);
    expect(r.segments[0].blockers[0].rise).toBeCloseTo(4, 9);
    expect(r.length).toBeCloseTo(17, 9);
    expect(r.runSeconds).toBeCloseTo(17 / m.runSpeed, 9);
    expect(r.walkSeconds).toBeCloseTo((17 / m.runSpeed) * 2, 9);
  });
  it("an observer on one side of a full-height wall sees fewer cells than there are, none beyond the wall", () => {
    const v = observerVisibility({ x: -5, z: 0 }, [wall], m, { width: 20, depth: 16 });
    expect(v.visible).toBeLessThan(v.total);
    expect(v.cells.filter((c) => c.x > 0.5).every((c) => !c.visible)).toBe(true);
    expect(v.cells.filter((c) => c.x < -0.5).every((c) => c.visible)).toBe(true);
    expect(v.cover[0]).toMatchObject({ id: "wall", cover: "high", visualOnly: false });
  });
  it("a generated object is measured by its box and labelled visual only", () => {
    const statue = obj("statue", { name: "Statue", asset: "users/u/models/s.glb", provenance: "visual only", position: { x: 0, y: 1.5, z: 0 }, size: { width: 2, depth: 2, height: 3 } });
    const v = observerVisibility({ x: -5, z: 0 }, [statue], m, { width: 20, depth: 16 });
    expect(v.cover[0]).toMatchObject({ id: "statue", visualOnly: true });
    expect(routeSegments([{ x: -3, z: 0 }, { x: 3, z: 0 }], [statue], m).segments[0].blockers[0]).toMatchObject({ name: "Statue", visualOnly: true });
  });
});
