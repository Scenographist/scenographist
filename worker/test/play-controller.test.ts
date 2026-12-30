/** #1223: looking, falling, jumping and reaching, on top of the walk. Distances are hand-stated. */
import { describe, expect, it } from "vitest";
import type { Scene, SceneObject } from "../../shared/scene";
import { aimedAt, jumpOf, playerAt, playStep, STILL, type Player, type PlayInput } from "../../shared/lens/games/play";
import { walkerFor, walkSolids, type Walker } from "../../shared/lens/games/walk";

const object = (id: string, kind: string, position: [number, number, number], size: [number, number, number], extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind, params: {}, position: { x: position[0], y: position[1], z: position[2] }, size: { width: size[0], height: size[1], depth: size[2] },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact", ...extra } as SceneObject);
const world = (objects: SceneObject[], discipline = "game") => {
  const scene = { discipline, settings: {}, objects, bounds: { width: 60, depth: 60, height: 20 } } as unknown as Scene;
  return { solids: walkSolids(scene), who: walkerFor(scene), bounds: scene.bounds };
};
const step = (w: ReturnType<typeof world>, p: Player, input: Partial<PlayInput>, dt = 1 / 60) => playStep(p, { ...STILL, ...input }, dt, w.solids, w.who, w.bounds);
const run = (w: ReturnType<typeof world>, p: Player, input: Partial<PlayInput>, seconds: number, dt = 1 / 60) => { for (let t = 0; t < seconds; t += dt) p = step(w, p, input, dt); return p; };

/** Two decks 3 m up, `gap` apart along −Z. The player runs and jumps from the last place that still holds them. */
function leap(gap: number, dt: number, speed: "fast" | "walk" = "fast") {
  const w = world([object("near", "platform", [0, 1.5, 5], [4, 3, 10]), object("far", "platform", [0, 1.5, -gap - 5], [4, 3, 10])]);
  let p: Player = playerAt({ x: 0, y: 3, z: 3, yaw: 0 }), jumped = false;
  for (let t = 0; t < 6; t += dt) {
    const next = step(w, p, { ahead: 1, fast: speed === "fast" }, dt);
    if (!jumped && next.inAir) { jumped = true; p = step(w, p, { ahead: 1, fast: speed === "fast", jump: true }, dt); } else p = next;
    if (jumped && !p.inAir) return p.y;
  }
  return p.y;
}

describe("jumping", () => {
  it("clears a gap within the set 3.5 m and falls short beyond it, at any frame rate", () => {
    for (const dt of [1 / 144, 1 / 60, 1 / 30]) {
      // The jump starts up to one frame before the edge.
      expect(leap(3.5 - 6 * dt - 0.03, dt), `${dt}`).toBeCloseTo(3, 6);
      expect(leap(3.56, dt), `${dt}`).toBe(0);
    }
  });
  it("rises to the set height and no more", () => {
    const w = world([]); let p = step(w, playerAt({ x: 0, y: 0, z: 0, yaw: 0 }), { jump: true }, 1 / 240), top = p.y;
    while (p.inAir) { p = step(w, p, {}, 1 / 240); top = Math.max(top, p.y); }
    expect(top).toBeCloseTo(1.2, 3);
    expect(p).toMatchObject({ y: 0, rise: 0, inAir: false });
  });
  it("gets onto a deck as high as the jump, and not onto one 5 cm higher", () => {
    const onto = (height: number) => { const w = world([object("deck", "platform", [0, height / 2, -5], [6, height, 6])]); return run(w, step(w, playerAt({ x: 0, y: 0, z: -1.2, yaw: 0 }), { jump: true, ahead: 1, fast: true }), { ahead: 1, fast: true }, 0.8).y; };
    expect(onto(1.2)).toBeCloseTo(1.2, 6);
    expect(onto(1.25)).toBe(0);
  });
  it("is stopped by a ceiling and by a wall in the air", () => {
    const low = world([object("ceiling", "box", [0, 2.6, 0], [8, 0.4, 8])]); let p = step(low, playerAt({ x: 0, y: 0, z: 0, yaw: 0 }), { jump: true }), top = 0;
    while (p.inAir) { p = step(low, p, {}); top = Math.max(top, p.y); }
    // The ceiling is 2.4 m up and the player 1.8 m tall.
    expect(top).toBeGreaterThan(0.5); expect(top).toBeLessThanOrEqual(0.6 + 1e-6);
    const wall = world([object("wall", "wall", [0, 2, -3], [8, 4, 0.2])]), at = run(wall, step(wall, playerAt({ x: 0, y: 0, z: 0, yaw: 0 }), { jump: true, ahead: 1, fast: true }), { ahead: 1, fast: true }, 2);
    expect(at.z).toBeGreaterThanOrEqual(-2.9 + 0.35 - 1e-5);
  });
  it("is only for a game's player", () => {
    const w = world([], "stage");
    expect(w.who.jump).toBeUndefined();
    expect(step(w, playerAt({ x: 0, y: 0, z: 0, yaw: 0 }), { jump: true })).toMatchObject({ y: 0, inAir: false });
  });
  it("has a gravity that follows from the settings", () => {
    const who = world([]).who as Walker, { gravity, speed } = jumpOf(who);
    // Up and down again takes 2v/g; at 6 m/s that is the gap less two 0.35 m radii.
    expect((2 * speed / gravity) * 6).toBeCloseTo(3.5 - 0.7, 9);
    expect(speed ** 2 / (2 * gravity)).toBeCloseTo(1.2, 9);
  });
});

describe("falling and looking", () => {
  it("falls off a deck in the time gravity takes, and walks down a stair without falling", () => {
    const w = world([object("deck", "platform", [0, 1, 0], [4, 2, 4])], "stage"); let p = playerAt({ x: 0, y: 2, z: -1.9, yaw: 0 }), t = 0;
    while (!p.inAir) p = step(w, p, { ahead: 1 }, 1 / 240);
    while (p.inAir) { p = step(w, p, { ahead: 1 }, 1 / 240); t += 1 / 240; }
    expect(p.y).toBe(0);
    expect(Math.abs(t - Math.sqrt(4 / 9.81))).toBeLessThan(0.01);
    const stair = world([object("stair", "stair", [0, 0.8, 0], [2, 1.6, 2.8], { params: { riser: 0.16, going: 0.28 } })], "stage"); let q = playerAt({ x: 0, y: 1.6, z: 1.3, yaw: 0 });
    for (let i = 0; i < 240; i++) { q = step(stair, q, { ahead: 1 }); expect(q.inAir).toBe(false); }
    expect(q.y).toBe(0);
  });
  it("turns freely and tilts no further than 85 degrees", () => {
    const w = world([]), p = step(w, playerAt({ x: 0, y: 0, z: 0, yaw: 170 }), { turn: 30, tilt: 200 });
    expect(p).toMatchObject({ yaw: 200, pitch: 85 });
    expect(step(w, p, { tilt: -400 }).pitch).toBe(-85);
  });
});

describe("what is ahead", () => {
  const things = [object("wall", "wall", [0, 1.5, -2], [6, 3, 0.2]), object("door", "opening", [0, 1, -2], [1, 2, 0.2]), object("lamp", "box", [2, 1.6, 0], [0.2, 0.2, 0.2]), object("room", "volume", [0, 1.5, 0], [8, 3, 8]), object("far", "box", [0, 1.6, 3], [1, 1, 1])];
  const aim = (yaw: number, pitch = 0, list = things) => aimedAt({ x: 0, y: 0, z: 0, yaw, pitch }, 1.6, list);
  it("is the door before its wall, and the thing looked at within 2.5 m", () => {
    expect(aim(0)).toMatchObject({ object: { id: "door" } });
    expect(aim(0)!.distance).toBeCloseTo(1.9, 9);
    expect(aim(0, 20)).toMatchObject({ object: { id: "wall" } });
    // Right is a turn of −90 degrees.
    expect(aim(-90)).toMatchObject({ object: { id: "lamp" } });
    // Its face is exactly 2.5 m away; a little further it is out of reach.
    expect(aim(180)).toMatchObject({ object: { id: "far" } });
    expect(aim(180, 0, [object("far", "box", [0, 1.6, 3.1], [1, 1, 1])])).toBeNull();
    expect(aim(-90, 0, things.map((o) => ({ ...o, visible: o.id !== "lamp" })))).toBeNull();
  });
});
