/** #1228: the kept start point, and what can be reached from it. Every place is hand-stated. */
import { describe, expect, it } from "vitest";
import { settingRegistry, type Scene, type SceneObject } from "../../shared/scene";
import { EXPERIENCE_KEY, newExperience } from "../../shared/lens/experience/saved";
import { navigate, objectReach, reachReport, roomReach, type Navigation } from "../../shared/lens/games/navigation";
import { PLAY_START_KEY, playStartAt, playStartOf } from "../../shared/lens/games/play-start";
import { walkerFor, walkSolids, walkStart } from "../../shared/lens/games/walk";

const object = (id: string, kind: string, position: [number, number, number], size: [number, number, number], extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind, params: {}, position: { x: position[0], y: position[1], z: position[2] }, size: { width: size[0], height: size[1], depth: size[2] },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact", ...extra } as SceneObject);
const sceneOf = (objects: SceneObject[], more: { discipline?: string; bounds?: [number, number]; start?: unknown } = {}) => ({
  discipline: more.discipline ?? "stage", settings: more.start ? { [PLAY_START_KEY]: more.start } : {}, objects,
  bounds: { width: more.bounds?.[0] ?? 12, depth: more.bounds?.[1] ?? 12, height: 8 } }) as unknown as Scene;
const square = (x0: number, z0: number, x1: number, z1: number) => ({ id: "room", outline: [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }] });
const walk = (scene: Scene): Navigation => { const nav = navigate(scene); expect(nav).not.toBeNull(); return nav!; };
const back = square(-6, -6, 6, -0.5), front = square(-6, 0.5, 6, 6);
/** A wall right across the scene at z = 0, with a door this wide in it. */
const divided = (door: number, more: SceneObject[] = [], at = 0) => [object("wall", "wall", [0, 1.5, 0], [12, 3, 0.2]),
  ...(door ? [object("door", "opening", [at, 1.05, 0], [door, 2.1, 0.2], { parentId: "wall", params: { type: "door" } } as never)] : []), ...more];

describe("the kept start point", () => {
  const start = { version: 1, x: 3, y: 0, z: -2, yaw: 90 };
  it("is where a walk begins, looking the way it was kept", () => {
    const scene = sceneOf([], { start }), who = walkerFor(scene), at = walkStart(scene, walkSolids(scene), who)!;
    expect([at.x, at.y, at.z]).toEqual([3, 0, -2]);
    // 90° to the left of −Z is −X.
    expect(((at.yaw % 360) + 360) % 360).toBeCloseTo(90, 6);
  });
  it("is kept on an upper floor, and moves to the nearest free place when something fills it", () => {
    const deck = object("deck", "platform", [3, 1.5, -2], [4, 3, 4]);
    const up = sceneOf([deck], { start: { ...start, y: 3 } });
    expect(walkStart(up, walkSolids(up), walkerFor(up))).toMatchObject({ x: 3, y: 3, z: -2 });
    const full = sceneOf([object("crate", "box", [3, 1, -2], [1, 2, 1])], { start }), moved = walkStart(full, walkSolids(full), walkerFor(full))!;
    expect(Math.hypot(moved.x - 3, moved.z + 2)).toBeGreaterThan(0.7);
    expect(Math.hypot(moved.x - 3, moved.z + 2)).toBeLessThan(1.6);
  });
  it("does not override a chosen place, and an unreadable one is no start point", () => {
    const scene = sceneOf([], { start });
    expect(walkStart(scene, [], walkerFor(scene), { x: -1, z: 1 })).toMatchObject({ x: -1, z: 1 });
    expect(playStartOf(sceneOf([], { start: { ...start, version: 2 } }))).toBeNull();
    expect(playStartOf(sceneOf([]))).toBeNull();
  });
  it("is rounded, with the turn between 0 and 360", () => {
    expect(playStartAt({ x: 1.23456, y: 0, z: -0.00001, yaw: -90.04 })).toEqual({ version: 1, x: 1.235, y: 0, z: 0, yaw: 270 });
    expect(playStartAt({ x: 0, y: 0, z: 0, yaw: 359.99 }).yaw).toBe(0);
  });
});

describe("what can be reached", () => {
  it("fills an empty scene, and every sampled place", () => {
    const nav = walk(sceneOf([]));
    expect(nav.places.length).toBe(nav.standing);
    expect(nav.trapped.size).toBe(0);
    expect(nav.places.length).toBeGreaterThanOrEqual(3600);
  });
  it("goes through a door wide enough for the body, wherever it stands on the grid, and not through a narrower one", () => {
    // The walker is 0.5 m wide.
    for (const at of [0, 0.07, 0.1, 0.133, 0.19]) {
      expect(roomReach(back, walk(sceneOf(divided(0.52, [], at)))), `at ${at}`).toBe("yes");
      expect(roomReach(back, walk(sceneOf(divided(0.48, [], at)))), `at ${at}`).toBe("no");
    }
    const none = walk(sceneOf(divided(0)));
    expect(roomReach(back, none)).toBe("no");
    expect(roomReach(front, none)).toBe("yes");
  });
  it("goes through a door in a wall that is turned 30°", () => {
    const turn = { x: 0, y: 30, z: 0 }, wall = object("wall", "wall", [0, 1.5, 0], [16, 3, 0.2], { rotation: turn });
    const scene = (door: number) => sceneOf([wall, object("door", "opening", [0, 1.05, 0], [door, 2.1, 0.2], { parentId: "wall", rotation: turn, params: { type: "door" } } as never)]);
    expect(roomReach(square(-1, -6, 1, -3), walk(scene(0.55)))).toBe("yes");
    expect(roomReach(square(-1, -6, 1, -3), walk(scene(0.45)))).toBe("no");
  });
  it("climbs stairs to a floor above, and reports the floor without them", () => {
    const deck = object("deck", "platform", [0, 1.35, -4], [12, 0.3, 4]), upper = (nav: Navigation) => nav.places.some((p) => Math.abs(p.y - 1.5) < 1e-6);
    const stair = object("stair", "stair", [0, 0.75, -0.5], [1.2, 1.5, 3], { rotation: { x: 0, y: 180, z: 0 }, params: { riser: 0.1875, going: 0.375 } } as never);
    expect(upper(walk(sceneOf([deck])))).toBe(false);
    expect(upper(walk(sceneOf([deck, stair])))).toBe(true);
  });
  it("says there is no way back from a pit a visitor can only drop into", () => {
    // They start on a deck that is 1 m up; the floor below has no way up.
    const deck = object("deck", "platform", [0, 0.5, 3], [12, 1, 6]), nav = walk(sceneOf([deck], { start: { version: 1, x: 0, y: 1, z: 3, yaw: 0 } }));
    expect(nav.start.y).toBe(1);
    expect(roomReach(square(-6, -6, 6, -1), nav)).toBe("no way back");
    expect(roomReach(square(-6, 1, 6, 6), nav)).toBe("yes");
  });
  it("counts a game player's jump back up as a way back, as high as the player jumps", () => {
    // They start on a deck and can only drop to the floor; the settings let a game's player jump 1.2 m.
    const reach = (height: number, discipline: string) => roomReach(square(-6, -6, 6, -1), walk(sceneOf([object("deck", "platform", [0, height / 2, 3], [12, height, 6])], { discipline, start: { version: 1, x: 0, y: height, z: 3, yaw: 0 } })));
    expect(reach(1, "stage")).toBe("no way back");
    expect(reach(1, "game")).toBe("yes");
    expect(reach(1.5, "game")).toBe("no way back");
  });
  it("does not take a step that was stopped for one that arrived, where the samples are far apart", () => {
    // 1.2 m between samples: two of them can lie on either side of a thin wall.
    const bounds: [number, number] = [210, 210], nav = walk(sceneOf([object("wall", "wall", [0, 1.5, 0.6], [210, 3, 0.05])], { bounds, start: { version: 1, x: 0, y: 0, z: 20, yaw: 0 } }));
    expect(nav.cell).toBeGreaterThan(1.1);
    expect(roomReach(square(-100, 2, 100, 100), nav)).toBe("yes");
    expect(roomReach(square(-100, -100, 100, -2), nav)).toBe("no");
  });
  it("lets only a game's player jump a gap, as far as the player can and no further", () => {
    const decks = (gap: number) => [object("near", "platform", [0, 1.5, 4], [4, 3, 4]), object("far", "platform", [0, 1.5, 2 - gap - 2], [4, 3, 4])];
    const over = (gap: number, discipline: string) => {
      const nav = walk(sceneOf(decks(gap), { discipline, bounds: [12, 16], start: { version: 1, x: 0, y: 3, z: 4, yaw: 0 } }));
      return nav.places.some((p) => p.y === 3 && p.z < 1.5 - gap);
    };
    expect(over(3, "game")).toBe(true);
    expect(over(3.6, "game")).toBe(false);
    expect(over(1, "stage")).toBe(false);
  });
});

describe("an object", () => {
  const vase = (x: number, y: number, z: number) => object("vase", "box", [x, y, z], [0.3, 0.3, 0.3], { group: "props" });
  const reach = (objects: SceneObject[], id = "vase") => { const scene = sceneOf(objects); return objectReach(objects.find((o) => o.id === id)!, walk(scene), walkerFor(scene).eyeHeight, objects); };
  it("is reached on the floor and not 5 m up", () => {
    expect(reach([vase(2, 0.15, -2)])).toBe("yes");
    expect(reach([vase(2, 5, -2)])).toBe("no");
  });
  it("is not reached behind a wall with no door, though it is close to it", () => {
    expect(reach(divided(0, [vase(0, 1, -0.6)]))).toBe("no");
    expect(reach(divided(1, [vase(0, 1, -0.6)], 4))).toBe("yes");
  });
  it("is not reached inside a closed box", () => {
    expect(reach([object("safe", "box", [0, 1, -2], [1, 2, 1]), vase(0, 1, -2)])).toBe("no");
  });
});

it("the report names rooms and loose things, and leaves out lights, walls and hidden objects", () => {
  const props = { group: "props" as const }, objects = divided(0, [object("near", "box", [2, 0.5, 3], [0.5, 1, 0.5], props), object("far", "box", [2, 0.5, -3], [0.5, 1, 0.5], props),
    object("hidden", "box", [1, 0.5, 3], [0.5, 1, 0.5], { ...props, visible: false }), object("lamp", "box", [1, 5, 3], [0.3, 0.3, 0.3], { group: "lights" })]);
  const scene = sceneOf(objects), plan = newExperience(scene, "exhibition-event");
  scene.settings[EXPERIENCE_KEY] = { ...plan, zones: [{ ...back, id: "back", name: "Back room" }, { ...front, id: "front", name: "Front room" }].map((z) => ({ ...z, kind: "experience", objectIds: [], notes: "" })) };
  expect(reachReport(scene)).toMatchObject({
    rooms: [{ id: "back", name: "Back room", reach: "no" }, { id: "front", name: "Front room", reach: "yes" }],
    objects: [{ id: "near", reach: "yes" }, { id: "far", reach: "no" }] });
  expect(reachReport(sceneOf([object("full", "box", [0, 2, 0], [14, 4, 14])]))).toBeNull();
});
it("is saved as a scene setting, and taken away with null", () => {
  const schema = settingRegistry.get(PLAY_START_KEY)!;
  expect(schema.safeParse(playStartAt({ x: 1, y: 0, z: 2, yaw: 10 })).success).toBe(true);
  expect(schema.safeParse(null).success).toBe(true);
  expect(schema.safeParse({ version: 1, x: 1, y: 0, z: Infinity, yaw: 0 }).success).toBe(false);
});
