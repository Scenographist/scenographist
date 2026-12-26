// A door hosted in a wall opens it, in Games walk mode and in new engine packages (#377, #562).
import { describe, expect, it } from "vitest";
import type { Scene, SceneObject } from "../../shared/scene";
import { colliders, stepCapsule } from "../../shared/lens/games/collision";
import { blockedDoors, doorCuts } from "../../shared/lens/games/doorways";
import { defaultGamesSettings } from "../../shared/lens/games/schema";
import { lineOfSight, routeSegments } from "../../shared/lens/games/metrics";
import { exportColliders, writeCollisionGlb } from "../services/export/collision";
import { readGlbJson, writeLayoutGlb } from "../services/export/glb";
import { planPackage } from "../services/export/manifest";
import { obj } from "./lens-helpers";

const wall = (over: Partial<SceneObject> = {}) => obj("wall", { kind: "wall", params: {}, size: { width: 4, depth: 0.2, height: 3 }, position: { x: 0, y: 1.5, z: 0 }, ...over });
const door = (id = "door", x = 0, over: Partial<SceneObject> = {}) => obj(id, { name: id, kind: "opening", parentId: "wall", params: { type: "door" }, size: { width: 1, depth: 0.2, height: 2.1 }, position: { x, y: 1.05, z: 0 }, ...over });
const scene = (objects: SceneObject[]): Scene => ({ id: "s", projectId: "p", title: "Doors", discipline: "game", revision: 1, bounds: { width: 20, depth: 20, height: 5 }, settings: {}, objects });
const volume = (list: { size: SceneObject["size"] }[]) => list.reduce((n, c) => n + c.size.width * c.size.depth * c.size.height, 0);

/** Signed volume and the worst normal of a node's mesh, read from the file's own bytes. */
function drawn(glb: Uint8Array, id: string) {
  const json = readGlbJson(glb), view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const start = 20 + view.getUint32(12, true) + 8;
  const node = json.nodes.find((n: { extras: { id?: string } }) => n.extras.id === id);
  const primitive = json.meshes[node.mesh].primitives[0];
  const read = (accessor: number) => {
    const a = json.accessors[accessor], v = json.bufferViews[a.bufferView];
    return Array.from({ length: a.count }, (_, i) => [0, 1, 2].map((k) => view.getFloat32(start + v.byteOffset + (i * 3 + k) * 4, true)));
  };
  const p = read(primitive.attributes.POSITION), n = read(primitive.attributes.NORMAL);
  const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  let six = 0, facing = Infinity;
  for (let i = 0; i < p.length; i += 3) {
    six += dot(p[i], cross(p[i + 1], p[i + 2]));
    const edge = (k: number) => p[i + k].map((v, j) => v - p[i][j]);
    facing = Math.min(facing, dot(cross(edge(1), edge(2)), n[i]));
  }
  return { volume: (six / 6) * node.scale[0] * node.scale[1] * node.scale[2], facing };
}

describe("doors open the wall they belong to", () => {
  it("leaves two piers and a head, whatever way the wall runs or turns", () => {
    const list = colliders([wall(), door("door", 0.5)]);
    expect(list.map((c) => [c.position.x, c.position.y, c.size.width, c.size.height])).toEqual([
      [-1, 1.5, 2, 3], [0.5, 2.55, 1, expect.closeTo(0.9, 9)], [1.5, 1.5, 1, 3],
    ]);
    const angle = 35 * Math.PI / 180;
    // The same wall drawn along Z, turned 35°; 0.5 m along it is (sin, cos).
    const turned = [wall({ size: { width: 0.2, depth: 4, height: 3 }, rotation: { x: 0, y: 35, z: 0 } }),
      door("door", 0, { size: { width: 0.2, depth: 1, height: 2.1 }, rotation: { x: 0, y: 35, z: 0 }, position: { x: 0.5 * Math.sin(angle), y: 1.05, z: 0.5 * Math.cos(angle) } })];
    const pieces = colliders(turned);
    expect(volume(pieces)).toBeCloseTo((4 * 3 - 2.1) * 0.2, 9);
    expect(pieces[1].position.x).toBeCloseTo(0.5 * Math.sin(angle), 9);
    expect(pieces[1].position.z).toBeCloseTo(0.5 * Math.cos(angle), 9);
    // A door drawn the other way round, at 90° to its wall's own frame, fits the same hole.
    expect(colliders([wall(), door("door", 0.5, { size: { width: 0.2, depth: 1, height: 2.1 }, rotation: { x: 0, y: 90, z: 0 } })]).map((c) => c.size.width)).toEqual(list.map((c) => expect.closeTo(c.size.width, 9)));
  });

  it("cuts two doors, a shared edge and an overlap once each", () => {
    const at = (a: number, b: number) => volume(colliders([wall(), door("a", a), door("b", b)]));
    expect(at(-1.2, 1.2)).toBeCloseTo((12 - 4.2) * 0.2, 9);
    expect(at(-0.5, 0.5)).toBeCloseTo((12 - 4.2) * 0.2, 9);
    expect(at(-0.25, 0.25)).toBeCloseTo((12 - 1.5 * 2.1) * 0.2, 9);
  });

  it("keeps the wall whole for a window, a hidden or unattached door, and one turned out of the wall; and names the doors that stay blocked", () => {
    const whole = (o: SceneObject, w = wall()) => expect(colliders([w, o])).toHaveLength(1);
    whole(door("window", 0, { params: { type: "window" } }));
    whole(door("hidden", 0, { visible: false }));
    const stuck = [door("loose", 0, { parentId: null }), door("skewed", 0, { rotation: { x: 0, y: 20, z: 0 } }), door("everything", 0, { size: { width: 4, depth: 0.2, height: 3 }, position: { x: 0, y: 1.5, z: 0 } })];
    for (const o of stuck) {
      whole(o);
      expect(blockedDoors([wall(), o]).map((x) => x.id)).toEqual([o.id]);
    }
    expect(blockedDoors([wall(), door(), door("window", 1.4, { params: { type: "window" }, size: { width: 0.5, depth: 0.2, height: 1 } })])).toEqual([]);
    expect(blockedDoors([wall(), door("elsewhere", 0, { parentId: null, position: { x: 0, y: 1.05, z: 5 } })])).toEqual([]);
  });

  it("declares each cut wall's own bounds, also where a door takes the whole end or a strip off the top", () => {
    const bounds = (over: Partial<SceneObject>) => {
      const glb = writeLayoutGlb(scene([wall(), door("door", 0, over)]), true, true), json = readGlbJson(glb);
      const { POSITION } = json.meshes[json.nodes.find((n: { extras: { id?: string } }) => n.extras.id === "wall").mesh].primitives[0].attributes;
      return [json.accessors[POSITION].min, json.accessors[POSITION].max];
    };
    expect(bounds({})).toEqual([[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]]);
    // 1 m off the right-hand end of a 4 m wall, full height.
    expect(bounds({ size: { width: 1, depth: 0.2, height: 3 }, position: { x: 1.5, y: 1.5, z: 0 } })).toEqual([[-0.5, -0.5, -0.5], [0.25, 0.5, 0.5]]);
    // The top 0.75 m of a 3 m wall, full length.
    expect(bounds({ size: { width: 4, depth: 0.2, height: 0.75 }, position: { x: 0, y: 2.625, z: 0 } })).toEqual([[-0.5, -0.5, -0.5], [0.5, 0.25, 0.5]]);
  });

  it("lets a player walk, route and see through the door, and blocks once beside it", () => {
    const m = defaultGamesSettings, objects = [wall(), door()], list = colliders(objects);
    const walk = (x: number) => {
      let p = { x, y: 0, z: 2 };
      for (let i = 0; i < 40; i++) p = stepCapsule(p, { x: 0, z: -0.1 }, list, m);
      return p.z;
    };
    expect(walk(0)).toBeCloseTo(-2, 6);
    expect(walk(0.9)).toBeGreaterThan(0);
    expect(routeSegments([{ x: 0, z: 2 }, { x: 0, z: -2 }], objects, m).segments[0].blockers).toEqual([]);
    expect(lineOfSight({ x: 0, y: 1.6, z: 2 }, { x: 0, y: 1.6, z: -2 }, objects)).toEqual({ clear: true, blockers: [] });
    // Along the wall's length the sight line crosses both piers and still names one wall.
    expect(lineOfSight({ x: -3, y: 1.6, z: 0 }, { x: 3, y: 1.6, z: 0 }, objects)).toEqual({ clear: false, blockers: ["wall"] });
  });
});

describe("engine packages", () => {
  it.each([["x", { width: 4, depth: 0.2, height: 3 }, { width: 1, depth: 0.2, height: 2.1 }], ["z", { width: 0.2, depth: 4, height: 3 }, { width: 0.2, depth: 1, height: 2.1 }]])(
    "draws a closed wall with the hole in it along %s, and the door as an empty node", (_axis, size, opening) => {
      const s = scene([wall({ size }), door("door", 0, { size: opening })]);
      const glb = writeLayoutGlb(s, true, true), json = readGlbJson(glb);
      const got = drawn(glb, "wall");
      expect(got.volume).toBeCloseTo((12 - 2.1) * 0.2, 6);
      expect(got.facing).toBeGreaterThan(0);
      const node = json.nodes.find((n: { extras: { id?: string } }) => n.extras.id === "door");
      expect(node).not.toHaveProperty("mesh");
      expect(node.extras).toMatchObject({ opensWall: "wall", parentId: "wall" });
      expect(node.scale).toEqual([opening.width, opening.height, opening.depth]);
    });

  it("names each piece, and keeps the bytes of packages frozen with an earlier writer", () => {
    const s = scene([wall(), door()]), bare = scene([wall()]);
    const nodes = (profile?: number) => readGlbJson(writeCollisionGlb(s, { target: "ue5", profile })).nodes.map((n: { name: string }) => n.name);
    expect(nodes(2)).toEqual(["UCX_wall", "UCX_wall_2", "UCX_wall_3"]);
    expect(nodes(1)).toEqual(["UCX_wall"]);
    for (const profile of [undefined, 1]) expect(writeCollisionGlb(s, { target: "godot4", profile })).toEqual(writeCollisionGlb(bare, { target: "godot4", profile }));
    // Without a door the new writer changes nothing.
    expect(writeCollisionGlb(bare, { target: "godot4", profile: 2 })).toEqual(writeCollisionGlb(bare, { target: "godot4", profile: 1 }));
    expect(writeLayoutGlb(bare, true, true)).toEqual(writeLayoutGlb(bare, true));
    expect(exportColliders(s)).toHaveLength(1);
  });

  it("warns before export about a door the player cannot use", () => {
    const s = scene([wall(), door("Stage door", 0, { parentId: null })]);
    const notes = (profile?: number) => planPackage(s, "engine", { "engine-collision": { target: "godot4", profile }, "engine-manifest": { target: "godot4", profile } }).warnings.filter((w) => w.includes("stays closed"));
    expect(notes(2)).toEqual([expect.stringMatching(/^Stage door: the wall stays closed here\. A door opens a wall when the wall is its parent/)]);
    expect(notes(1)).toEqual([]);
    expect(doorCuts(s.objects).walls.size).toBe(0);
  });
});
