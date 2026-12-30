import { beforeEach, describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene } from "./scene-fixtures";
import { obj } from "./lens-helpers";
import { applyOps, SceneValidationError, type Scene, type SceneObject, type SceneOp } from "../../shared/scene";
import { assertMountsCarried, carryMounted, isSeated, mountProblems, rehangOps } from "../../shared/lens/stage/mounting";
import { fixtureOnBar } from "../../shared/lens/stage/sightlines";
import { rotate } from "../../shared/lens/geometry";
import { rigMvr } from "../../shared/export/mvr";
import { stagePlanShapes } from "../../shared/export/plans";

// The rig of #847: a 12 m bar at 6 m with a profile and a fresnel 0.25 m under it.
const bar = (over: Partial<SceneObject> = {}) => obj("lx1", {
  kind: "lighting_position", group: "lights", name: "LX 1",
  params: { type: "bar", label: "LX1", length: 12, height: 6 },
  position: { x: 0, y: 6, z: -2.5 }, size: { width: 12, depth: 0.1, height: 0.1 }, ...over,
});
const lamp = (id: string, offset: number, channel: number, over: Partial<SceneObject> = {}) => obj(id, {
  kind: "fixture", group: "lights", name: id,
  params: { type: channel === 1 ? "profile" : "fresnel", mode: "1ch", channel, universe: 1, address: channel, colour: "#ffffff", purpose: "Front", positionId: "lx1", offset, focus: { x: 1, y: 0, z: 2 }, beamAngle: 26 },
  position: { x: -6 + offset, y: 5.75, z: -2.5 }, size: { width: 0.3, depth: 0.3, height: 0.4 }, ...over,
});
const rig = (...objects: SceneObject[]): Scene => ({
  id: "s", projectId: "p", title: "Rig", discipline: "stage", revision: 1, bounds: { width: 12, depth: 8, height: 4 }, settings: {},
  objects: objects.length ? objects : [bar(), lamp("profile", 0.5, 1), lamp("fresnel", 1.25, 2)],
});
const find = (s: Scene, id: string) => s.objects.find((o) => o.id === id)!;
const down: SceneOp = { type: "move", id: "lx1", position: { x: 0, y: 3, z: -2.5 } };
const carried = (s: Scene, ...ops: SceneOp[]) => applyOps(s, carryMounted(s, ops));

describe("a bar and what hangs on it", () => {
  it("6 to 3 m: height, both fixtures and nothing else", () => {
    const before = rig(), after = carried(before, down);
    expect(find(after, "lx1")).toMatchObject({ position: { y: 3 }, params: { height: 3, length: 12 } });
    for (const id of ["profile", "fresnel"]) {
      expect(find(after, id).position).toEqual({ ...find(before, id).position, y: 2.75 });
      // Patch, offset along the bar and focus point are the same.
      expect(find(after, id).params).toEqual(find(before, id).params);
      expect(find(after, id).id).toBe(id);
    }
  });
  it("turns fixtures about the bar's centre and keeps their distance along it", () => {
    const after = carried(rig(), { type: "rotate", id: "lx1", rotation: { x: 0, y: 90, z: 0 } });
    for (const id of ["profile", "fresnel"]) {
      const f = find(after, id), at = fixtureOnBar(find(after, "lx1"), (f.params as { offset: number }).offset);
      expect(f.position.x).toBeCloseTo(at.x, 9);
      expect(f.position.z).toBeCloseTo(at.z, 9);
      expect(f.position.y).toBe(5.75);
      expect(f.rotation).toEqual({ x: 0, y: 90, z: 0 });
    }
  });
  it("turns an already tilted fixture as one rigid body, poles included", () => {
    for (const rotation of [{ x: 20, y: -35, z: 60 }, { x: 10, y: 90, z: 0 }, { x: -170, y: 5, z: 33 }]) {
      const s = rig(bar(), lamp("profile", 0.5, 1, { rotation }));
      const f = find(carried(s, { type: "rotate", id: "lx1", rotation: { x: 0, y: 40, z: 0 } }), "profile");
      for (const v of [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }]) {
        const want = rotate(rotate(v, rotation), { x: 0, y: 40, z: 0 }), got = rotate(v, f.rotation);
        for (const k of ["x", "y", "z"] as const) expect(got[k]).toBeCloseTo(want[k], 9);
      }
    }
  });
  it("lengthens with the fixtures at the same distance from the end, and will not cut one off", () => {
    const wide: SceneOp = { type: "resize", id: "lx1", size: { width: 14, depth: 0.1, height: 0.1 } };
    const after = carried(rig(), wide);
    expect(find(after, "lx1").params).toMatchObject({ length: 14 });
    for (const id of ["profile", "fresnel"]) expect(isSeated(find(after, "lx1"), find(after, id))).toBe(true);
    const far = rig(bar(), lamp("profile", 11, 1));
    expect(() => carryMounted(far, [{ ...wide, size: { width: 10, depth: 0.1, height: 0.1 } }])).toThrow("LX 1 was not shortened: profile hangs 11.00 m along it");
  });
  it("refuses a locked fixture, a tilt and a bar on the floor, with the reason", () => {
    const locked = rig(bar(), lamp("profile", 0.5, 1), lamp("fresnel", 1.25, 2, { locked: true }));
    expect(() => carryMounted(locked, [down])).toThrow("LX 1 was not moved: fresnel hangs on it and is locked");
    expect(() => carryMounted(rig(), [{ type: "rotate", id: "lx1", rotation: { x: 0, y: 0, z: 10 } }])).toThrow("it can only turn on the plan");
    expect(() => carryMounted(rig(), [{ ...down, position: { x: 0, y: 0, z: 0 } } as SceneOp])).toThrow("must be above the floor");
  });
  it("leaves alone fixtures the batch places itself, other bars' fixtures and other edits", () => {
    const s = rig(bar(), lamp("profile", 0.5, 1), lamp("loose", 1, 3, { params: { ...lamp("x", 1, 3).params, positionId: null } }));
    const own: SceneOp = { type: "move", id: "profile", position: { x: 2, y: 2.75, z: -2.5 } };
    const after = carried(s, own, down);
    expect(find(after, "profile").position).toEqual(own.position);
    expect(find(after, "loose")).toEqual(find(s, "loose"));
    const other: SceneOp[] = [{ type: "rename", id: "lx1", name: "Bar" }, { type: "move", id: "loose", position: { x: 0, y: 1, z: 0 } }];
    expect(carryMounted(s, other)).toBe(other);
  });
  it("a rig an older edit pulled apart: shown, rehung, or picked up when the bar returns", () => {
    const broken = applyOps(rig(), [down]);
    expect(mountProblems(broken, find(broken, "lx1"))).toMatchObject({ stale: true, away: [{ id: "profile" }, { id: "fresnel" }] });
    const fixed = carried(broken, ...rehangOps(broken, find(broken, "lx1")));
    expect(fixed.objects).toEqual(carried(rig(), down).objects);
    expect(mountProblems(fixed, find(fixed, "lx1"))).toMatchObject({ stale: false, away: [] });
    const back = carried(broken, { ...down, position: { x: 0, y: 6, z: -2.5 } } as SceneOp);
    expect(back.objects).toEqual(rig().objects);
  });
  it("the server's check passes the carried batch and names what a bare one leaves behind", () => {
    const s = rig(), bare = applyOps(s, [down]);
    expect(() => assertMountsCarried(s, bare, [down])).toThrow(SceneValidationError);
    expect(() => assertMountsCarried(s, bare, [down])).toThrow("(LX 1, profile, fresnel)");
    const full = carryMounted(s, [down]);
    expect(() => assertMountsCarried(s, applyOps(s, full), full)).not.toThrow();
  });
});

describe("through the API", () => {
  let user: TestUser, scene: Scene;
  const input = ({ provenance: _p, ...o }: SceneObject) => o;
  beforeEach(async () => {
    await resetDatabase();
    user = await registerUser("bars@example.test");
    scene = await createScene(user);
    expect((await edit(user, scene.id, rig().objects.map((o) => ({ type: "add", object: input(o) }) as SceneOp))).status).toBe(200);
    scene = await getScene(user, scene.id);
  });
  /** Fixture centres in metres, read from the MVR bytes without the app's own reader. */
  const mvrCentres = (s: Scene) => {
    const xml = strFromU8(unzipSync(rigMvr(s, { hierarchy: "flat" }))["GeneralSceneDescription.xml"]);
    return Object.fromEntries(Array.from(xml.matchAll(/<Fixture name="([^"]+)"[^>]*>\s*<Matrix>([^<]+)<\/Matrix>/g), (m) => {
      const origin = Array.from(m[2].matchAll(/\{([^}]+)\}/g), (g) => g[1]).at(-1)!;
      const [x, y, z] = origin.split(",").map(Number);
      // MVR is Z up in millimetres: (x, -z, y).
      return [m[1], { x: x / 1000, y: z / 1000, z: -y / 1000 }];
    }));
  };
  it("refuses a bare bar move whole, and saves the complete one as one revision", async () => {
    const bare = await edit(user, scene.id, [down]);
    expect(bare.status).toBe(422);
    expect(JSON.stringify(await bare.json())).toContain("profile, fresnel");
    expect(await getScene(user, scene.id)).toEqual(scene);

    expect((await edit(user, scene.id, carryMounted(scene, [down]))).status).toBe(200);
    const after = await getScene(user, scene.id);
    expect(after.revision).toBe(scene.revision + 1);
    // Saved scene, plan and MVR hold the same places (0.1 mm).
    const plan = stagePlanShapes(after), mvr = mvrCentres(after);
    expect(Object.keys(mvr)).toHaveLength(2);
    for (const id of ["profile", "fresnel"]) {
      const f = find(after, id);
      expect(f.position.y).toBe(2.75);
      for (const k of ["x", "y", "z"] as const) expect(Math.abs(mvr[id][k] - f.position[k])).toBeLessThan(1e-4);
      const channel = String((f.params as { channel: number }).channel);
      const label = plan.find((p) => p.type === "text" && p.text === channel) as { at: { x: number; y: number } };
      expect(label.at.x).toBeCloseTo(f.position.x - 0.15, 9);
      expect(label.at.y).toBeCloseTo(-f.position.z + 0.2, 9);
    }
  });
  it("a bar move from before someone else's edit changes nothing, and works from the current revision", async () => {
    const mine = scene, p = find(mine, "profile").position;
    const send = (base: Scene, ops: SceneOp[]) => requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: base.revision, ops }));
    expect((await send(mine, [{ type: "move", id: "profile", position: { ...p, x: p.x + 0.5 } }])).status).toBe(200);
    const theirs = await getScene(user, scene.id);
    expect((await send(mine, carryMounted(mine, [down]))).status).toBe(409);
    expect(await getScene(user, scene.id)).toEqual(theirs);
    expect((await send(theirs, carryMounted(theirs, [down]))).status).toBe(200);
    const done = await getScene(user, scene.id);
    expect(find(done, "profile").position).toMatchObject({ x: p.x + 0.5, y: 2.75 });
    expect(find(done, "fresnel").position.y).toBe(2.75);
  });
  it("a lowered and turned bar keeps its fixtures' places in an MVR that nests them", () => {
    // Saved positions are the scene's own, so parents change only how the file is written.
    const frame = obj("frame", { name: "Frame", group: "lights", position: { x: 1, y: 6.5, z: -1 }, rotation: { x: 0, y: 20, z: 0 } });
    const nested = rig(frame, bar({ parentId: "frame" }), lamp("profile", 0.5, 1, { parentId: "lx1" }), lamp("fresnel", 1.25, 2, { parentId: "lx1" }));
    const moved = carried(nested, down, { type: "rotate", id: "lx1", rotation: { x: 0, y: 30, z: 0 } });
    expect(["profile", "fresnel"].map((id) => find(moved, id).position.y)).toEqual([2.75, 2.75]);
    const xml = strFromU8(unzipSync(rigMvr({ ...nested, ...moved }))["GeneralSceneDescription.xml"]);
    const node = String.raw`name="([^"]+)"[^>]*>\s*<Matrix>([^<]+)<\/Matrix>`;
    const [, outer, outerMatrix, inner, innerMatrix, held] = new RegExp(`<GroupObject ${node}<ChildList><GroupObject ${node}<ChildList>([\\s\\S]*?)</ChildList></GroupObject>`).exec(xml)!;
    expect([outer, inner]).toEqual(["Frame", "LX 1"]);
    // {u}{v}{w}{o} as row vectors, in millimetres and Z up.
    const rows = (t: string) => Array.from(t.matchAll(/\{([^}]+)\}/g), (g) => g[1].split(",").map(Number));
    const into = (o: number[], m: number[][]) => [0, 1, 2].map((k) => o[0] * m[0][k] + o[1] * m[1][k] + o[2] * m[2][k] + m[3][k]);
    const fixtures = Array.from(held.matchAll(new RegExp(`<Fixture ${node}`, "g")));
    expect(fixtures.map((m) => m[1]).sort()).toEqual(["fresnel", "profile"]);
    for (const [, name, matrix] of fixtures) {
      const at = into(into(rows(matrix)[3], rows(innerMatrix)), rows(outerMatrix));
      const p = find(moved, name).position;
      [p.x, -p.z, p.y].forEach((v, k) => expect(Math.abs(at[k] / 1000 - v)).toBeLessThan(1e-4));
    }
  });
  it("a command carries the fixtures and its undo puts everything back, height included", async () => {
    const calls = [{ tool: "move", input: { id: "lx1", position: { x: 0, y: 3, z: -2.5 } } }];
    const res = await requestAs(user, `/api/scenes/${scene.id}/commands/apply`, json("POST", { instruction: "lower LX1 to 3 m", calls }));
    expect(res.status).toBe(201);
    const moved = await getScene(user, scene.id);
    expect(find(moved, "lx1").params).toMatchObject({ height: 3 });
    expect(find(moved, "fresnel").position.y).toBe(2.75);
    const { command } = (await res.json()) as { command: { id: string } };
    const take = await requestAs(user, `/api/scenes/${scene.id}/takes`);
    expect(await take.text()).toContain("move LX 1 with 2 fixtures, height 6.0 m to 3.0 m");
    expect((await requestAs(user, `/api/commands/${command.id}/undo`, json("POST", {}))).status).toBe(200);
    const back = await getScene(user, scene.id);
    for (const o of scene.objects) expect(find(back, o.id)).toMatchObject({ position: o.position, rotation: o.rotation, params: o.params });
  });
  it("undo of a bar move is refused once the bar's own settings were edited since (#552)", async () => {
    const calls = [{ tool: "move", input: { id: "lx1", position: { x: 0, y: 3, z: -2.5 } } }];
    const res = await requestAs(user, `/api/scenes/${scene.id}/commands/apply`, json("POST", { instruction: "lower LX1 to 3 m", calls }));
    const { command } = (await res.json()) as { command: { id: string } };
    const params = { ...find(await getScene(user, scene.id), "lx1").params, label: "FOH" };
    expect((await edit(user, scene.id, [{ type: "set params", id: "lx1", params }])).status).toBe(200);
    const later = await getScene(user, scene.id);
    expect((await requestAs(user, `/api/commands/${command.id}/undo`, json("POST", {}))).status).toBe(409);
    expect(await getScene(user, scene.id)).toEqual(later);
  });
  it("a command is refused with the locked fixture's name before anything is written", async () => {
    expect((await edit(user, scene.id, [{ type: "set locked", id: "fresnel", locked: true }])).status).toBe(200);
    const before = await getScene(user, scene.id);
    const res = await requestAs(user, `/api/scenes/${scene.id}/commands/apply`, json("POST", { instruction: "lower", calls: [{ tool: "move", input: { id: "lx1", position: { x: 0, y: 3, z: -2.5 } } }] }));
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("fresnel hangs on it and is locked");
    expect(await getScene(user, scene.id)).toEqual(before);
  });
});
