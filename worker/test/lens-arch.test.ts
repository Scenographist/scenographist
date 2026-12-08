import { openingType } from "../../shared/lens/geometry";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDatabase, registerUser, requestAs } from "./helpers";
import { ops, read, sceneFor, obj } from "./lens-helpers";
import {
  areaTable,
  clearances,
  planOpenings,
  planRooms,
  planWalls,
  sectionCut,
} from "../../shared/lens/arch/plan";
import { finishSwatch, finishesBoard, scheduleCsv, scheduleRows } from "../../shared/lens/arch/schedule";
import { sunDirection, sunPosition } from "../../shared/lens/arch/sun";
import { defaultArchSettings } from "../../shared/lens/arch/schema";
import { feetInches, formatArea, formatLengthIn } from "../../shared/units";

const room = (id: string, name: string, x: number, w: number, d: number) =>
  obj(id, { name, kind: "volume", role: "room", position: { x, y: 1.4, z: 0 }, size: { width: w, depth: d, height: 2.8 } });
const corridor = (gap: number) => [
  obj("wa", { kind: "wall", position: { x: -(gap / 2 + 0.1), y: 1.4, z: 0 }, size: { width: 0.2, depth: 4, height: 2.8 } }),
  obj("wb", { kind: "wall", position: { x: gap / 2 + 0.1, y: 1.4, z: 0 }, size: { width: 0.2, depth: 4, height: 2.8 } }),
  obj("d1", { kind: "opening", params: { type: "door" }, position: { x: 0, y: 1.05, z: -3 }, size: { width: 1, depth: 0.2, height: 2.1 } }),
  obj("d2", { kind: "opening", params: { type: "door" }, position: { x: 0, y: 1.05, z: 3 }, size: { width: 1, depth: 0.2, height: 2.1 } }),
];

describe("plan", () => {
  it("a 4 × 5 m room reports 20.00 m²", () => {
    const rooms = planRooms([room("r", "Lounge", 0, 4, 5)]);
    expect(rooms[0].area).toBeCloseTo(20, 9);
    expect(formatArea(rooms[0].area)).toBe("20.00 m²");
  });
  it("the area table total equals the sum of its rows", () => {
    const t = areaTable([room("a", "Lounge", 0, 4, 5), room("b", "Bar", 10, 3, 3)]);
    expect(t.rows.map((r) => r.name)).toEqual(["Lounge", "Bar"]);
    expect(t.total).toBeCloseTo(t.rows.reduce((s, r) => s + r.area, 0), 9);
    expect(t.total).toBeCloseTo(29, 9);
  });
  it("walls carry thickness, doors a swing arc of their width, windows none", () => {
    const wall = planWalls([obj("w", { kind: "wall", size: { width: 5, depth: 0.2, height: 3 } })])[0];
    expect(wall.thickness).toBeCloseTo(0.2, 9);
    expect(wall.length).toBeCloseTo(5, 9);
    const [door, window] = planOpenings([
      obj("d", { kind: "opening", params: { type: "door" }, size: { width: 0.9, depth: 0.2, height: 2.1 } }),
      obj("win", { kind: "opening", params: { type: "window" }, size: { width: 1.2, depth: 0.2, height: 1.2 } }),
    ]);
    expect(door.swing!.radius).toBeCloseTo(0.9, 9);
    for (const p of door.swing!.arc) expect(Math.hypot(p.x - door.swing!.hinge.x, p.z - door.swing!.hinge.z)).toBeCloseTo(0.9, 9);
    expect(window.swing).toBeNull();
  });
  it("section cut lists what the line crosses with levels and ceiling heights", () => {
    const cut = sectionCut([room("r", "Lounge", 0, 4, 5), obj("p", { kind: "platform", position: { x: 0, y: 0.15, z: 0 }, size: { width: 2, depth: 2, height: 0.3 } })], { x: 0, z: -5 }, { x: 0, z: 5 });
    expect(cut.pieces.map((p) => p.id).sort()).toEqual(["p", "r"]);
    expect(cut.levels).toEqual([0, 0.3]);
    expect(cut.ceilings[0].height).toBeCloseTo(2.8, 9);
    const lounge = cut.pieces.find((p) => p.id === "r")!;
    expect(lounge.s1 - lounge.s0).toBeCloseTo(5, 9);
  });
});

describe("clearances", () => {
  it("a 0.72 m route against a 0.90 m minimum is a conflict; 0.95 m is not", () => {
    const narrow = clearances(corridor(0.72), defaultArchSettings);
    const route = narrow.conflicts.find((c) => c.kind === "route")!;
    expect(route.measured).toBeCloseTo(0.72, 6);
    expect(route.message).toBe("route narrows to 0.72 m, minimum 0.90 m");
    expect(clearances(corridor(0.95), defaultArchSettings).conflicts.filter((c) => c.kind === "route")).toEqual([]);
  });
  it("an object in a chair's free zone is a conflict, and moving it clears it", () => {
    const chair = obj("chair", { name: "Chair", group: "props", role: "chair", position: { x: 0, y: 0.4, z: 0 }, size: { width: 0.5, depth: 0.5, height: 0.8 } });
    const table = obj("table", { name: "Table", group: "props", role: "table", position: { x: 0, y: 0.4, z: 0.6 }, size: { width: 1, depth: 0.4, height: 0.75 } });
    expect(clearances([chair, table], defaultArchSettings).conflicts.some((c) => c.kind === "free-zone" && c.objectIds[0] === "chair")).toBe(true);
    const moved = { ...table, position: { x: 0, y: 0.4, z: 3 } };
    expect(clearances([chair, moved], defaultArchSettings).conflicts).toEqual([]);
  });
});

describe("sun and units", () => {
  it("the sun is below the horizon at local midnight at mid-latitude", () => {
    expect(sunPosition({ latitude: 51.5, longitude: -0.13, utcOffset: 0, date: "2026-06-21", time: "00:00" }).elevation).toBeLessThan(0);
  });
  it("is near the zenith at noon on the equinox on the equator, and due south at noon in London", () => {
    expect(sunPosition({ latitude: 0, longitude: 0, utcOffset: 0, date: "2026-03-20", time: "12:00" }).elevation).toBeGreaterThan(87);
    const london = sunPosition({ latitude: 51.5, longitude: 0, utcOffset: 0, date: "2026-06-21", time: "12:00" });
    expect(london.azimuth).toBeGreaterThan(175);
    expect(london.azimuth).toBeLessThan(185);
    // Solstice noon elevation 90 - 51.5 + 23.44 ≈ 61.9°, within the NOAA method's ~1°.
    expect(london.elevation).toBeCloseTo(61.9, 0);
    const d = sunDirection({ azimuth: 180, elevation: 0 }, 0);
    expect(d.z).toBeCloseTo(1, 9);
  });
  it("feet and inches to the nearest 1/8 inch", () => {
    expect(feetInches(1)).toBe(`3' 3 3/8"`);
    expect(feetInches(0.3048)).toBe(`1' 0"`);
    expect(formatLengthIn(2.5, "metric")).toBe("2.5 m");
    expect(formatLengthIn(2.5, "imperial")).toBe(`8' 2 3/8"`);
  });
});

describe("schedule and finishes", () => {
  const chair = (id: string, x: number) => obj(id, { name: "Dining chair", group: "props", position: { x, y: 0.4, z: 0 }, size: { width: 0.45, depth: 0.5, height: 0.85 }, material: "Oak", notes: "Stackable" });
  it("groups each item once with its quantity and size", () => {
    const rows = scheduleRows([chair("a", 0), chair("b", 1), obj("t", { name: "Table", group: "props", size: { width: 1.8, depth: 0.9, height: 0.75 }, material: "Walnut" }), obj("w", { kind: "wall" })]);
    expect(rows.map((r) => [r.item, r.quantity])).toEqual([["Dining chair", 2], ["Table", 1]]);
    expect(rows[0]).toMatchObject({ width: 0.45, depth: 0.5, height: 0.85, finish: "Oak", notes: "Stackable", objectIds: ["a", "b"] });
    expect(scheduleCsv(rows).split("\n")[1]).toBe("Dining chair,2,0.450,0.500,0.850,Oak,Stackable,exact,");
    const carriageReturn = scheduleCsv(scheduleRows([obj("cr", { name: "Chair\rA", group: "props", notes: "One\rTwo" })]));
    expect(carriageReturn).toContain('"Chair\rA"');
    expect(carriageReturn).toContain('"One\rTwo"');
  });
  it("one swatch per material with the objects that use it", () => {
    const board = finishesBoard([chair("a", 0), chair("b", 1), obj("t", { name: "Table", material: "Walnut" })]);
    expect(board.map((f) => [f.name, f.objects.length])).toEqual([["Oak", 2], ["Walnut", 1]]);
    expect(board.map((f) => f.swatch)).toEqual(["#c49a6c", "#5c3d2e"]);
    expect(finishSwatch("#AABBCC")).toBe("#aabbcc");
    expect(finishSwatch("Mystery finish")).toBe(finishSwatch("mystery finish"));
    expect(finishSwatch("Mystery finish")).toMatch(/^hsl\(\d+ 25% 55%\)$/);
  });
});

describe("lens-arch setting", () => {
  beforeEach(resetDatabase);
  const value = { ...defaultArchSettings, sun: { latitude: 51.5, longitude: -0.13, utcOffset: 0, date: "2026-06-21", time: "15:00", label: "London" } };
  it("accepts a valid value and reads it back; refuses an unknown field", async () => {
    const { user, scene } = await sceneFor("arch@example.test", "architecture");
    expect((await ops(user, scene, [{ type: "set scene setting", key: "lens-arch", value }])).status).toBe(200);
    expect((await read(user, scene.id)).settings["lens-arch"]).toEqual(value);
    expect((await ops(user, scene, [{ type: "set scene setting", key: "lens-arch", value: { ...value, colour: "red" } }], scene.revision + 1)).status).toBe(400);
  });
  it("another user's scene returns 404", async () => {
    const { scene } = await sceneFor("arch2@example.test", "interior");
    const other = await registerUser("arch-other@example.test");
    expect((await requestAs(other, `/api/scenes/${scene.id}`)).status).toBe(404);
    expect((await ops(other, scene, [{ type: "set scene setting", key: "lens-arch", value }])).status).toBe(404);
  });
});

describe("openings from #7", () => {
  it("tells doors from windows by sill height when nothing names them", () => {
    const base = { params: {}, name: "Opening", role: "", size: { width: 1, depth: 0.2, height: 2.1 } };
    expect(openingType({ ...base, position: { x: 0, y: 1.05, z: 0 } })).toBe("door");
    expect(openingType({ ...base, size: { width: 1, depth: 0.2, height: 1.2 }, position: { x: 0, y: 1.5, z: 0 } })).toBe("window");
    expect(openingType({ ...base, name: "Window W1", position: { x: 0, y: 1.05, z: 0 } })).toBe("window");
  });
});
