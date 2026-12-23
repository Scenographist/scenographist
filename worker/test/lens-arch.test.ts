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
  traceRooms,
} from "../../shared/lens/arch/plan";
import { PDFDocument } from "pdf-lib";
import { archPlanPdf, archPlanShapes } from "../../shared/export/plans";
import { layout } from "../../shared/export/drawing";
import type { Scene } from "../../shared/scene";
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

const wall = (id: string, x: number, z: number, len: number, alongX: boolean) =>
  obj(id, { kind: "wall", role: "wall", position: { x, y: 1.5, z }, size: alongX ? { width: len, depth: 0.2, height: 3 } : { width: 0.2, depth: len, height: 3 } });
// Centre lines 4.2 × 5.2 m, 0.2 m walls: 4 × 5 m clear. North and south stop at the side walls' faces.
const box = [wall("n", 0, -2.6, 4, true), wall("s", 0, 2.6, 4, true), wall("e", 2.1, 0, 5.4, false), wall("w", -2.1, 0, 5.4, false)];
describe("rooms from walls", () => {
  it("four walls enclosing a 4 × 5 m space give one 20.00 m² room at the wall height", () => {
    const { rooms, skipped } = traceRooms(box);
    expect(skipped).toBe(0);
    expect(rooms).toHaveLength(1);
    expect(formatArea(rooms[0].area)).toBe("20.00 m²");
    expect(rooms[0]).toMatchObject({ rotation: 0, floor: 0, height: 3 });
    expect(rooms[0].centre.x).toBeCloseTo(0, 9);
    expect(rooms[0].centre.z).toBeCloseTo(0, 9);
    expect(rooms[0].wallIds.sort()).toEqual(["e", "n", "s", "w"]);
  });
  it("two rooms sharing a wall are traced separately; an open layout gives none", () => {
    const two = [...box, wall("n2", 4.1, -2.6, 3.8, true), wall("s2", 4.1, 2.6, 3.8, true), wall("e2", 6.1, 0, 5.4, false)];
    const { rooms } = traceRooms(two);
    expect(rooms.map((r) => Number(r.area.toFixed(2))).sort()).toEqual([19, 20]);
    expect(traceRooms(box.slice(0, 3))).toEqual({ rooms: [], skipped: 0 });
  });
  it("a loop that already holds a room is left out", () => {
    const existing = obj("r", { kind: "volume", role: "room", position: { x: 0, y: 1.5, z: 0 }, size: { width: 4, depth: 5, height: 3 } });
    expect(traceRooms([...box, existing])).toEqual({ rooms: [], skipped: 1 });
  });
  it("a rotated box of walls gives a rotated room", () => {
    const turn = (o: ReturnType<typeof obj>) => {
      const c = Math.cos(Math.PI / 6),
        s = Math.sin(Math.PI / 6);
      // rotate() turns local +X to (cos, -sin) for a positive y rotation.
      return { ...o, position: { x: o.position.x * c + o.position.z * s, y: o.position.y, z: -o.position.x * s + o.position.z * c }, rotation: { x: 0, y: 30, z: 0 } };
    };
    const { rooms } = traceRooms(box.map(turn));
    expect(rooms).toHaveLength(1);
    expect(rooms[0].area).toBeCloseTo(20, 6);
    expect(((rooms[0].rotation % 90) + 90) % 90).toBeCloseTo(30, 6);
  });
});

describe("interior plan PDF", () => {
  const scene = (objects = box): Scene => ({ id: "i", projectId: "p", title: "Flat", discipline: "interior", revision: 1, settings: {}, bounds: { width: 20, depth: 20, height: 5 }, objects });
  it("generates with the provenance mark", async () => {
    const doc = await PDFDocument.load(await archPlanPdf(scene([...box, obj("d", { kind: "opening", params: { type: "door" }, position: { x: 0, y: 1.05, z: 2.6 }, size: { width: 0.9, depth: 0.2, height: 2.1 } })])));
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getSubject()).toMatch(/^EXACT/);
    expect(doc.getKeywords()).toContain("scale:1:50");
    const visual = await PDFDocument.load(await archPlanPdf(scene([...box, obj("sofa", { provenance: "visual only" })])));
    expect(visual.getSubject()).toMatch(/^VISUAL ONLY/);
  });
  it("at 1:50 a 10 m wall measures 200 mm on the page", () => {
    const { toPage } = layout(archPlanShapes(scene([wall("long", 0, 0, 10, true)])), 50);
    expect(toPage({ x: 5, y: 0 }).x - toPage({ x: -5, y: 0 }).x).toBeCloseTo(200, 6);
  });
  it("with a section cut it also draws section A–A' with its levels", async () => {
    const room = obj("r", { name: "Lounge", kind: "volume", role: "room", position: { x: 0, y: 1.4, z: 0 }, size: { width: 4, depth: 5, height: 2.8 } });
    const plain = archPlanShapes(scene([...box, room]));
    const cut = archPlanShapes(scene([...box, room]), [{ x: -3, z: 0 }, { x: 3, z: 0 }]);
    const texts = (shapes: typeof plain) => shapes.flatMap((s) => (s.type === "text" ? [s.text] : []));
    expect(texts(plain).some((t) => t.startsWith("Section A-A'"))).toBe(false);
    expect(texts(cut)).toContain("Section A-A' · 6.0 m");
    expect(texts(cut)).toContain("+0.00 m");
    expect(texts(cut)).toContain("Lounge: ceiling 2.80 m");
    const doc = await PDFDocument.load(await archPlanPdf(scene([...box, room]), [{ x: -3, z: 0 }, { x: 3, z: 0 }]));
    expect(doc.getTitle()).toBe("Flat — plan and section");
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
