import { describe, expect, it } from "vitest";
import type { SceneObject } from "../../shared/scene";
import { rotate } from "../../shared/lens/geometry";
import { playerAt, playStep, settled, STILL, type Player } from "../../shared/lens/games/play";
import { stuckIn, walkerFor, walkSolids } from "../../shared/lens/games/walk";
import { addObjectCue, setChange } from "../../shared/playback/authoring";
import { makeRecord, replay } from "../../shared/playback/replay";
import { cueState, objectsNow, sameShapes, turned } from "../../shared/playback/scene-state";
import { emptyScore, readScore, scoreSchema, type Score, type TrackParam } from "../../shared/playback/score";
import { legacyToScore48, score48ToLegacy } from "../../shared/playback/score48";
import { manifestFromSnapshot, snapshotTargets } from "../../shared/playback/targets";
import { seconds } from "../../shared/playback/ticks";
import { WalkThrough } from "../../shared/playback/walk-through";
import { threeRoomScene, threeRoomScore } from "../../tests/fixtures/playback/three-room";

const obj = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({ id, name: id, parentId: null, kind: "box", group: "set", role: "", params: {}, position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "draft", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false, ...extra });
const value = (id: string, param: TrackParam, value: number, kind: "object" | "light" = "object") => ({ trackId: `${id}-${param}`, target: { kind, id }, param, value });
const near = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => { for (const k of ["x", "y", "z"] as const) expect(a[k]).toBeCloseTo(b[k], 9); };

describe("what cues do to the objects", () => {
  it("shows, hides, moves and turns an object from where the scene puts it", () => {
    const crate = obj("crate", { position: { x: 2, y: 0.5, z: 1 }, rotation: { x: 0, y: 30, z: 0 }, visible: false });
    const s = cueState([crate, obj("other")], [value("crate", "visible", 1), value("crate", "move-x", 1.5), value("crate", "move-z", -2), value("crate", "turn", 45)]);
    expect(Array.from(s.keys())).toEqual(["crate"]);
    expect(s.get("crate")).toEqual({ visible: true, position: { x: 3.5, y: 0.5, z: -1 }, rotation: { x: 0, y: 75, z: 0 } });
    expect(cueState([crate], [value("crate", "visible", 0.49)]).get("crate")!.visible).toBe(false);
    expect(cueState([crate], [value("crate", "gain", 1), value("gone", "visible", 0)]).size).toBe(0);
  });
  it("takes along what belongs to it: a quarter turn left about the vertical takes +X to −Z", () => {
    const table = obj("table", { position: { x: 1, y: 0, z: 1 } }), lamp = obj("lamp", { parentId: "table", position: { x: 3, y: 1, z: 1 } });
    const s = cueState([table, lamp], [value("table", "turn", 90), value("table", "move-y", 0.5)]);
    near(s.get("lamp")!.position, { x: 1, y: 1.5, z: -1 });
    expect(s.get("lamp")!.rotation.y).toBe(90);
    // The lamp's own move is made in the table's frame of the scene, before the table turns.
    near(cueState([table, lamp], [value("table", "turn", 90), value("lamp", "move-x", 1)]).get("lamp")!.position, { x: 1, y: 1, z: -2 });
    expect(cueState([table, lamp], [value("table", "visible", 0), value("lamp", "visible", 1)]).get("lamp")!.visible).toBe(false);
  });
  it("gives a lamp its own level times that of the bar it hangs on", () => {
    const bar = obj("bar", { kind: "lighting_position" }), lamp = obj("lamp", { kind: "fixture", params: { positionId: "bar" } });
    const s = cueState([bar, lamp], [value("bar", "intensity", 0.5, "light"), value("lamp", "intensity", 0.4)]);
    expect(s.get("lamp")!.level).toBeCloseTo(0.2, 12);
    expect(s.get("bar")!.level).toBe(0.5);
    expect(cueState([bar], [value("bar", "intensity", 7, "light")]).get("bar")!.level).toBe(1);
  });
  it("turns a leaning object as a rotation about the vertical does, also where its angles are not unique", () => {
    const vertical = (v: { x: number; y: number; z: number }, by: number) => { const c = Math.cos((by * Math.PI) / 180), s = Math.sin((by * Math.PI) / 180); return { x: c * v.x + s * v.z, y: v.y, z: -s * v.x + c * v.z }; };
    for (const r of [{ x: 20, y: 30, z: 40 }, { x: -170, y: 80, z: 5 }, { x: 0, y: 90, z: 30 }, { x: 25, y: -90, z: 10 }, { x: 90, y: 0, z: 0 }, { x: 0, y: 0, z: 90 }])
      for (const by of [90, -35, 180]) for (const v of [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0.3, y: -0.5, z: 0.8 }]) near(rotate(v, turned(r, by)), vertical(rotate(v, r), by));
  });
  it("ends for a circle of parents, and keeps the same list when no cue has a say", () => {
    const a = obj("a", { parentId: "b" }), b = obj("b", { parentId: "a" });
    expect(cueState([a, b], [value("a", "move-x", 1)]).get("b")!.position.x).toBe(1);
    const list = [a, b];
    expect(objectsNow(list, new Map())).toBe(list);
  });
  it("tells a fade from a move", () => {
    const lamp = obj("lamp"), at = (level: number, x: number) => cueState([lamp], [value("lamp", "intensity", level), value("lamp", "move-x", x)]);
    expect(sameShapes(at(0, 1), at(1, 1))).toBe(true);
    expect(sameShapes(at(0, 1), at(0, 2))).toBe(false);
  });
});

describe("the score's new parameters", () => {
  const base = { ...emptyScore(), tracks: [{ id: "t", target: { kind: "object" as const, id: "crate" }, param: "visible" as const, base: 0 }] };
  it("are read, survive the 48 kHz score, and have limits and a scene object", () => {
    expect(readScore(base).status).toBe("ok");
    expect(score48ToLegacy(legacyToScore48(base))).toEqual(base);
    expect(scoreSchema.safeParse({ ...base, tracks: [{ ...base.tracks[0], base: 2 }] }).success).toBe(false);
    expect(scoreSchema.safeParse({ ...base, tracks: [{ ...base.tracks[0], target: { kind: "zone", id: "z" } }] }).success).toBe(false);
    const cue = { id: "c", order: 0, trigger: { type: "time" as const, at: 0 }, changes: [{ trackId: "t", curve: "step" as const, points: [{ at: 0, value: 3 }] }] };
    expect(readScore({ ...base, cues: [cue] })).toMatchObject({ status: "invalid", issues: [expect.stringContaining("visible runs from 0 to 1")] });
  });
  it("are written by one edit, on the same tracks the next time", () => {
    const add = (score: Score, action: Parameters<typeof addObjectCue>[1]["action"], after = 0) => { const r = addObjectCue(score, { stopId: "stop-c", zoneId: "room-c", objectId: "screen-c", after, frames: 25, action }); if (!r.ok) throw new Error(r.error); return r.score; };
    const one = add(emptyScore(), { do: "move", x: 0, y: 0, z: -2, turn: 90 });
    expect(one.tracks.map((t) => [t.param, t.base])).toEqual([["move-z", 0], ["turn", 0]]);
    expect(one.cues[0]).toMatchObject({ trigger: { type: "zone-entry", zoneId: "room-c", rearm: "once" }, changes: [{ curve: "linear", points: [{ at: seconds(1), value: -2 }] }, { points: [{ value: 90 }] }] });
    // Back to where it was is a move by nothing.
    const two = add(one, { do: "move", x: 0, y: 0, z: 0, turn: 0 }, seconds(5));
    expect(two.tracks).toEqual(one.tracks);
    expect(two.cues[1].changes.map((c) => c.points[0].value)).toEqual([0, 0]);
    const shown = add(two, { do: "appear" });
    expect(shown.tracks.at(-1)).toMatchObject({ param: "visible", base: 0 });
    expect(addObjectCue(emptyScore(), { stopId: "s", zoneId: "z", objectId: "o", after: 0, frames: 1, action: { do: "move", x: 0, y: 0, z: 0, turn: 0 } }).ok).toBe(false);
    const change = { ...one.cues[0].changes[0], points: [{ at: 0, value: -40 }] };
    expect(setChange(one, one.cues[0].id, change).ok).toBe(true);
    expect(setChange(one, one.cues[0].id, { ...change, points: [{ at: 0, value: -4000 }] })).toMatchObject({ ok: false, error: "move-z runs from -1000 to 1000" });
  });
});

const scene = threeRoomScene(), { zones } = snapshotTargets(scene), at = (x: number) => ({ x, y: 0, z: 0 });
describe("a walk through the score", () => {
  it("fires one cue for one entry, however often the place is reported", () => {
    const walk = new WalkThrough(threeRoomScore(), zones);
    walk.at(at(-8));
    walk.apply({ kind: "play" });
    for (let i = 0; i <= 160; i++) { walk.at(at(-8 + i / 10)); walk.advance(seconds(0.05)); }
    expect(walk.fires.filter((f) => f.cueId === "cue-c-enter")).toHaveLength(1);
    // From room to corridor to room and so on: one input for each change, none for the steps between.
    expect(walk.log.filter((i) => i.input.kind === "presence").map((i) => (i.input as { zoneIds: string[] }).zoneIds)).toEqual([["room-a"], [], ["room-b"], [], ["room-c"]]);
    walk.at(at(4)); walk.at(at(6));
    expect(walk.fires.filter((f) => f.cueId === "cue-c-enter")).toHaveLength(1);
  });
  it("fires a cue armed for every entry again on the way back in", () => {
    const score = threeRoomScore();
    score.cues = [{ id: "again", order: 0, trigger: { type: "zone-entry", zoneId: "room-b", after: 0, rearm: "every-entry" }, changes: [] }];
    const walk = new WalkThrough(score, zones);
    walk.apply({ kind: "play" });
    for (const x of [0, 4, 0, 1, 4, 0]) { walk.at(at(x)); walk.advance(seconds(1)); }
    expect(walk.fires.map((f) => f.tick)).toEqual([0, seconds(2), seconds(5)]);
  });
  it("replays to the same cues at the same ticks, on a quick and on a slow screen", async () => {
    let wall = 0;
    const walk = new WalkThrough(threeRoomScore(), zones, () => wall), events: { cueId: string; tick: number; pass: number }[] = [];
    walk.at(at(-8));
    walk.apply({ kind: "play" });
    // An uneven screen, there and back again, with a rest, and Go once the score waits for it.
    for (let i = 0; wall < 48_000; i++) {
      const ms = [7, 16, 33, 91][i % 4];
      wall += ms;
      const s = wall / 1000;
      walk.at(at(s < 12 ? -8 + (16 * s) / 12 : s < 26 ? 8 : Math.max(-8, 8 - (s - 26) * 2)));
      walk.advance(Math.round(seconds(1) * (ms / 1000)));
      if (walk.playback.held) walk.apply({ kind: "go" });
    }
    for (const e of walk.events) if (e.type === "cue") events.push({ cueId: e.cueId, tick: e.tick, pass: e.pass });
    expect(events.map((e) => e.cueId).sort()).toEqual(["cue-a-out", "cue-b-hold", "cue-c-enter", "cue-open", "cue-pulse", "cue-tie-0", "cue-tie-1", "cue-tie-2"]);
    const manifest = await manifestFromSnapshot("take-1", scene), record = await makeRecord(threeRoomScore(), manifest, "seed", [...walk.log]);
    for (const displayHz of [120, 24]) expect((await replay(record, threeRoomScore(), manifest, { displayHz, wallSeconds: 50 })).cueOrder).toEqual(events);
  });
  it("fires nothing while paused, and counts the room somebody is in when it plays on", () => {
    const walk = new WalkThrough(threeRoomScore(), zones), count = () => walk.fires.filter((f) => f.cueId === "cue-c-enter").length;
    walk.at(at(-8)); walk.apply({ kind: "play" }); walk.advance(seconds(1)); walk.apply({ kind: "pause" });
    const logged = walk.log.length;
    // Through the room and out again: nobody is told, and its one time is not used up.
    walk.at(at(8)); walk.at(at(4));
    expect([count(), walk.log.length]).toEqual([0, logged]);
    walk.apply({ kind: "play" }); walk.apply({ kind: "pause" });
    walk.at(at(8));
    expect(count()).toBe(0);
    walk.apply({ kind: "play" });
    expect(count()).toBe(1);
    walk.apply({ kind: "pause" }); walk.apply({ kind: "play" });
    expect(count()).toBe(1);
  });
  it("fires nothing after the end", () => {
    const score = { ...threeRoomScore(), durationTicks: seconds(5), loop: null };
    score.cues = score.cues.filter((c) => c.id === "cue-c-enter");
    const walk = new WalkThrough(score, zones);
    walk.apply({ kind: "play" }); walk.advance(seconds(9));
    expect(walk.ended).toBe(true);
    walk.at(at(8));
    expect(walk.fires).toHaveLength(0);
  });
});

describe("the person when things move by themselves", () => {
  const who = walkerFor({ discipline: "stage", settings: {} }), bounds = { width: 20, depth: 20, height: 6 };
  const deck = (y: number, visible = true) => walkSolids({ settings: {}, objects: [obj("deck", { kind: "platform", position: { x: 0, y: y / 2, z: 0 }, size: { width: 3, height: y, depth: 3 }, visible })] });
  it("goes up and down with a lift, and falls when the floor is gone", () => {
    let p: Player = { ...playerAt({ x: 0, y: 1, z: 0, yaw: 0 }) };
    expect(settled(p, deck(1), who)).toBe(p);
    for (let y = 1; y <= 2; y += 0.05) p = settled(p, deck(y), who);
    expect(p.y).toBeCloseTo(2, 1);
    expect(p.inAir).toBe(false);
    p = settled(p, deck(2, false), who);
    expect(p.inAir).toBe(true);
    for (let i = 0; i < 60; i++) p = playStep(p, STILL, 1 / 60, deck(2, false), who, bounds);
    expect(p).toMatchObject({ y: 0, inAir: false });
  });
  it("leaves a large thing put over somebody by the nearest way that no wall closes, and never through the wall", () => {
    // The near edge is 1.5 m away, but a wall stands just outside it, in panels too short to count as near. The next edge is 4.5 m away.
    const solids = walkSolids({ settings: {}, objects: [obj("plate", { position: { x: 0, y: 1, z: 0 }, size: { width: 10, height: 2, depth: 10 } }), ...Array.from({ length: 15 }, (_, i) => obj(`panel-${i}`, { position: { x: 5.6, y: 1.5, z: 1.2 * (i - 7) }, size: { width: 0.2, height: 3, depth: 1.2 } }))] });
    const go = (yaw: number) => { let p = playerAt({ x: 3.5, y: 0, z: 0.5, yaw }); for (let i = 0; i < 480 && stuckIn(p, solids, who).length; i++) p = playStep(p, { ...STILL, ahead: 1 }, 1 / 60, solids, who, { width: 20, depth: 20, height: 4 }); return p; };
    const out = go(180);
    expect(stuckIn(out, solids, who)).toEqual([]);
    expect(out.z).toBeGreaterThan(5.2);
    expect(go(-90).x).toBeLessThan(5.26);
  });
  it("walks through what is out of sight and stops at it once it is there", () => {
    const wall = obj("wall", { position: { x: 0, y: 1, z: -2 }, size: { width: 6, height: 2, depth: 0.2 } }), objects = [wall];
    const go = (visible: number) => { let p = playerAt({ x: 0, y: 0, z: 0, yaw: 0 }); const solids = walkSolids({ settings: {}, objects: objectsNow(objects, cueState(objects, [value("wall", "visible", visible)])) }); for (let i = 0; i < 240; i++) p = playStep(p, { ...STILL, ahead: 1 }, 1 / 60, solids, who, bounds); return p.z; };
    expect(go(0)).toBeLessThan(-3);
    expect(go(1)).toBeGreaterThan(-2);
  });
});
