// Opening schedule fit against the host wall (#140): each expected value below
// is worked by hand from the fixture, not read back from the code under test.
import { describe, expect, it } from "vitest";
import { obj } from "./lens-helpers";
import { FIT_INSIDE, OPENING_HEADER, openingFit, openingScheduleCsv } from "../../shared/lens/arch/openings";
import type { Scene, SceneObject } from "../../shared/scene";

// A 4 m long, 0.2 m thick, 2.8 m tall wall standing on the floor, centred at (0, 0).
const wall = (over: Partial<SceneObject> = {}) =>
  obj("w", { name: "Wall", kind: "wall", position: { x: 0, y: 1.4, z: 0 }, size: { width: 4, depth: 0.2, height: 2.8 }, ...over });
const door = (over: Partial<SceneObject> = {}) =>
  obj("d", { name: "Door", kind: "opening", parentId: "w", params: { type: "door" }, position: { x: 0, y: 1.05, z: 0 }, size: { width: 1, depth: 0.2, height: 2.1 }, ...over });
const scene = (objects: SceneObject[]): Scene =>
  ({ id: "s", projectId: "p", title: "Fit", discipline: "interior", revision: 3, settings: {}, bounds: { width: 20, depth: 20, height: 5 }, objects }) as Scene;
function rows(objects: SceneObject[]) {
  const [head, ...body] = openingScheduleCsv(scene(objects), { revision: 3, take: null }).trim().split("\r\n").map((l) => l.split(",").map((c) => c.replace(/^"|"$/g, "")));
  expect(head).toEqual(OPENING_HEADER);
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

describe("opening fit in its host wall", () => {
  it("a door inside its wall, with sill and head from Y and height", () => {
    expect(openingFit(door(), wall())).toBe(FIT_INSIDE);
    // Door centre 1.05 m, height 2.1 m: bottom 0, head 2.1.
    const [r] = rows([wall(), door()]);
    expect([r["Bottom (m)"], r["Head (m)"], r.Fit]).toEqual(["0", "2.1", FIT_INSIDE]);
  });
  it("a door 0.3 m past the wall's end is flagged with that distance", () => {
    // Wall ends at x = 2; door spans 1.3 … 2.3.
    expect(openingFit(door({ position: { x: 1.8, y: 1.05, z: 0 } }), wall())).toBe("extends 0.3 m past host wall end");
    expect(openingFit(door({ position: { x: -1.8, y: 1.05, z: 0 } }), wall())).toBe("extends 0.3 m past host wall end");
    // Flush with the end is inside.
    expect(openingFit(door({ position: { x: 1.5, y: 1.05, z: 0 } }), wall())).toBe(FIT_INSIDE);
  });
  it("sill and head outside the wall are separate notes", () => {
    // A window from 2.2 to 3.0 m against a 2.8 m wall: head 0.2 m above.
    const high = door({ params: { type: "window" }, position: { x: 0, y: 2.6, z: 0 }, size: { width: 1, depth: 0.2, height: 0.8 } });
    expect(openingFit(high, wall())).toBe("head 0.2 m above host wall top");
    // A wall raised onto a 0.15 m slab: a door from 0 starts 0.15 m below its base.
    const raised = wall({ position: { x: 0, y: 1.55, z: 0 } });
    expect(openingFit(door(), raised)).toBe("sill 0.15 m below host wall base");
    // Both at once, plus the end, in a fixed order: the door runs −0.1 … 3.1 m, the wall 0.15 … 2.95 m.
    const tall = door({ position: { x: 1.8, y: 1.5, z: 0 }, size: { width: 1, depth: 0.2, height: 3.2 } });
    expect(openingFit(tall, raised)).toBe("extends 0.3 m past host wall end; sill 0.25 m below host wall base; head 0.15 m above host wall top");
  });
  it("is measured along a skewed wall, not along X", () => {
    // Wall turned 30°: its length runs along (cos 30°, −sin 30°). A door 1.5 m along it is
    // inside (ends at 2.0); 1.8 m along ends at 2.3, 0.3 m past.
    const yaw = 30, r = (yaw * Math.PI) / 180;
    const at = (s: number) => ({ x: s * Math.cos(r), y: 1.05, z: -s * Math.sin(r) });
    const skew = wall({ rotation: { x: 0, y: yaw, z: 0 } });
    expect(openingFit(door({ position: at(1.5), rotation: { x: 0, y: yaw, z: 0 } }), skew)).toBe(FIT_INSIDE);
    expect(openingFit(door({ position: at(1.8), rotation: { x: 0, y: yaw, z: 0 } }), skew)).toBe("extends 0.3 m past host wall end");
    // The same door left unrotated pokes out across the wall's line instead.
    expect(openingFit(door({ position: at(0) }), skew)).toBe(FIT_INSIDE);
    // Moved 0.5 m off the wall's centre line (half thickness 0.1): 0.4 m off.
    const off = { x: 0.5 * Math.sin(r), y: 1.05, z: 0.5 * Math.cos(r) };
    expect(openingFit(door({ position: off, rotation: { x: 0, y: yaw, z: 0 } }), skew)).toBe("centre 0.4 m off host wall line");
  });
  it("a wall drawn along Z (depth longer than width) is measured along Z", () => {
    const alongZ = wall({ size: { width: 0.2, depth: 4, height: 2.8 } });
    expect(openingFit(door({ position: { x: 0, y: 1.05, z: 1.5 }, size: { width: 0.2, depth: 1, height: 2.1 } }), alongZ)).toBe(FIT_INSIDE);
    expect(openingFit(door({ position: { x: 0, y: 1.05, z: 2.2 }, size: { width: 0.2, depth: 1, height: 2.1 } }), alongZ)).toBe("extends 0.7 m past host wall end");
  });
  it("no host, a hidden host, and repeated labels keep their own IDs", () => {
    const free = door({ id: "loose", parentId: null });
    const hiddenWall = wall({ id: "w2", visible: false });
    const inHidden = door({ id: "d2", parentId: "w2" });
    const twin = door({ id: "d3", position: { x: -1, y: 1.05, z: 0 } });
    const r = rows([wall(), door({ position: { x: 1, y: 1.05, z: 0 } }), twin, free, hiddenWall, inHidden]);
    expect(r.map((x) => [x["Opening ID"], x.Opening, x["Host wall ID"], x.Fit])).toEqual([
      ["loose", "Door", "", "no host wall"],
      ["d", "Door", "w", FIT_INSIDE],
      ["d3", "Door", "w", FIT_INSIDE],
      ["d2", "Door", "", "host wall hidden"],
    ]);
  });
});

// #494: the owner decided an excess of exactly 1 mm is inside. The replay is the
// 3,280-placement probe from docs/session-handoffs/2026-12-14/A3-boundary-probe.ts:
// 41 yaws x 4 origins (one 1 km away) x 4 boundaries x 5 excesses. Before the
// nanometre rounding, the exact 1 mm case split 76/88 (end), 82/82 (centre),
// 123/41 (sill) and 82/82 (head). Every other excess must keep its verdict.
describe("exactly 1 mm past a wall boundary (#494)", () => {
  const offsets = [0, 0.0009, 0.001, 0.0011, 0.01];
  const origins = [[0, 0, 0], [4, 2, -3], [-19, -3, 18], [1000, 900, -1000]];
  const verdicts = (kind: "end" | "centre" | "sill" | "head", excess: number) => {
    const counts = { inside: 0, outside: 0 };
    for (let step = 0; step < 41; step++) {
      const yaw = step * 8, angle = (yaw * Math.PI) / 180, rotation = { x: 0, y: yaw, z: 0 };
      for (const [x, y, z] of origins) {
        const host = obj("w", { kind: "wall", position: { x, y: y + 1.4, z }, size: { width: 4, height: 2.8, depth: 0.2 }, rotation });
        const along = kind === "end" ? 1.5 + excess : 0;
        const across = kind === "centre" ? 0.1 + excess : 0;
        const centreHeight = kind === "sill" ? 0.5 - excess : kind === "head" ? 2.3 + excess : 0.5;
        const opening = obj("o", {
          kind: "opening", parentId: "w", rotation, size: { width: 1, height: 1, depth: 0.2 },
          position: { x: x + along * Math.cos(angle) + across * Math.sin(angle), y: y + centreHeight, z: z - along * Math.sin(angle) + across * Math.cos(angle) },
        });
        counts[openingFit(opening, host) === FIT_INSIDE ? "inside" : "outside"]++;
      }
    }
    return counts;
  };
  for (const kind of ["end", "centre", "sill", "head"] as const) {
    it(`${kind}: every placement agrees, and exactly 1 mm is inside`, () => {
      expect(offsets.map((excess) => verdicts(kind, excess))).toEqual([
        { inside: 164, outside: 0 },
        { inside: 164, outside: 0 },
        { inside: 164, outside: 0 },
        { inside: 0, outside: 164 },
        { inside: 0, outside: 164 },
      ]);
    });
  }
  it("1 mm plus one nanometre is outside, and its note still reads in millimetres", () => {
    expect(openingFit(door({ position: { x: 1.501000001, y: 1.05, z: 0 } }), wall())).toBe("extends 0.001 m past host wall end");
    expect(openingFit(door({ position: { x: 1.501, y: 1.05, z: 0 } }), wall())).toBe(FIT_INSIDE);
  });
});
