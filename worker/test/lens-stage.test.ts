import { beforeEach, describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { unzipSync, strFromU8 } from "fflate";
import { resetDatabase, registerUser, requestAs } from "./helpers";
import { input, obj, ops, read, sceneFor } from "./lens-helpers";
import {
  beamPool,
  deriveSeats,
  patchTable,
  poolDiameter,
  rowLetter,
  sightlines,
  summaryLine,
} from "../../shared/lens/stage/sightlines";
import type { FixtureParams, SeatingBlockParams } from "../../shared/lens/stage/schema";
import { readMvr, rigMvr } from "../../shared/export/mvr";
import { stagePlanPdf, stagePlanShapes, stageSectionPdf } from "../../shared/export/plans";
import { layout } from "../../shared/export/drawing";
import type { Scene, SceneObject } from "../../shared/scene";

const block = (over: Partial<SeatingBlockParams> = {}): SeatingBlockParams => ({
  section: "Stalls",
  rows: 3,
  seatsPerRow: 4,
  rowSpacing: 0.9,
  seatSpacing: 0.5,
  floorLevel: 0.5,
  risePerRow: 0.2,
  eyeHeight: 1.12,
  firstRow: "A",
  firstSeat: 1,
  ...over,
});
const fixture = (over: Partial<FixtureParams> = {}): FixtureParams => ({
  type: "profile",
  mode: "1ch",
  channel: 1,
  universe: 1,
  address: 1,
  colour: "#ffffff",
  purpose: "Front light",
  positionId: "lx1",
  offset: 2,
  focus: { x: 0, y: 0, z: 0 },
  beamAngle: 26,
  ...over,
});
const settings = {
  actingArea: [
    { x: -2, z: -2 },
    { x: 2, z: -2 },
    { x: 2, z: 2 },
    { x: -2, z: 2 },
  ],
  targetHeight: 1,
};

describe("seat derivation", () => {
  it("derives every seat, row letter, number and eye point from a block", () => {
    const seats = deriveSeats(obj("b", { kind: "seating_block", params: block(), position: { x: 0, y: 1, z: 10 } }));
    expect(seats).toHaveLength(12);
    expect(Array.from(new Set(seats.map((s) => s.row)))).toEqual(["A", "B", "C"]);
    expect(seats.filter((s) => s.row === "A").map((s) => s.number)).toEqual([1, 2, 3, 4]);
    const c1 = seats.find((s) => s.row === "C" && s.number === 1)!;
    expect(c1.eye.y).toBeCloseTo(0.5 + 2 * 0.2 + 1.12, 9);
    expect(c1.eye.x).toBeCloseTo(-0.75, 9);
    expect(seats.find((s) => s.row === "A")!.eye.z).toBeCloseTo(10 - 0.9, 9);
    expect(rowLetter("A", 26)).toBe("AA");
  });
});

describe("sightlines", () => {
  const seat = obj("seat", {
    kind: "seating_block",
    group: "people",
    params: block({ rows: 1, seatsPerRow: 1, floorLevel: 0, risePerRow: 0, eyeHeight: 1.2 }),
    position: { x: 0, y: 0.6, z: 10 },
  });
  const platform = obj("platform", { name: "downstage platform", position: { x: 0, y: 1.5, z: 5 }, size: { width: 10, depth: 1, height: 3 } });
  it("a seat with a clear view sees the whole acting area", () => {
    const r = sightlines([seat], settings);
    expect(r.seats[0].visible).toBe(1);
    expect(r.fullView).toBe(1);
  });
  it("a platform blocks the seat, and removing it clears the view", () => {
    const blocked = sightlines([seat, platform], settings);
    expect(blocked.seats[0].visible).toBe(0);
    expect(blocked.seats[0].blockers).toEqual(["platform"]);
    expect(blocked.fullView).toBe(0);
    expect(sightlines([seat], settings).seats[0].visible).toBe(1);
  });
  it("a border hung low blocks the view; one hung high does not", () => {
    const low = obj("border", { kind: "masking", params: { type: "border", width: 10, height: 1 }, position: { x: 0, y: 1.5, z: 5 }, size: { width: 10, depth: 0.1, height: 1 } });
    const high = { ...low, position: { x: 0, y: 6, z: 5 } };
    expect(sightlines([seat, low], settings).seats[0].visible).toBe(0);
    expect(sightlines([seat, high], settings).seats[0].visible).toBe(1);
  });
  it("counts seats that lose a named set piece", () => {
    const upstage = obj("up", { name: "the upstage left platform", position: { x: -1, y: 0.25, z: -1.5 }, size: { width: 1, depth: 1, height: 0.5 } });
    const r = sightlines([seat, platform, upstage], settings);
    expect(r.lost.up).toBe(1);
    expect(summaryLine(r)).toBe("0% of seats see the full acting area. 1 seats lose the upstage left platform.");
  });
  it("a target inside a platform the performer stands on is not blocked by it", () => {
    const stage = obj("deck", { position: { x: 0, y: 0.5, z: 0 }, size: { width: 6, depth: 6, height: 1 } });
    const r = sightlines([seat, stage], { ...settings, targetHeight: 1 });
    expect(r.seats[0].visible).toBe(1);
  });
});

describe("beam pool", () => {
  it("pool diameter for a fixture pointing straight down", () => {
    expect(poolDiameter(6, 30)).toBeCloseTo(2 * 6 * Math.tan(Math.PI / 12), 9);
    const pts = beamPool({ x: 0, y: 6, z: 0 }, { x: 0, y: 0, z: 0 }, 30);
    for (const p of pts) expect(Math.hypot(p.x, p.z)).toBeCloseTo(poolDiameter(6, 30) / 2, 6);
  });
});

const stageScene = (extra: SceneObject[] = []): Scene => ({
  id: "scn",
  projectId: "p",
  title: "Orbital Opera, main stage",
  discipline: "stage",
  bounds: { width: 24, depth: 14, height: 12 },
  revision: 1,
  settings: {},
  objects: [
    obj("platform", { name: "Platform 10 m", position: { x: 0, y: 0.2, z: 0 }, size: { width: 10, depth: 2, height: 0.4 } }),
    obj("lx1", { kind: "lighting_position", group: "lights", params: { type: "bar", label: "LX1", length: 10, height: 7 }, position: { x: 0, y: 7, z: -2 }, size: { width: 10, depth: 0.1, height: 0.1 } }),
    obj("f1", { kind: "fixture", group: "lights", name: "Profile 1", params: fixture() }),
    obj("f2", { kind: "fixture", group: "lights", name: "Wash 2", params: fixture({ type: "wash", channel: 2, address: 10, colour: "#ff0000" }) }),
    obj("f3", { kind: "fixture", group: "lights", name: "Mover 3", params: fixture({ type: "moving head", mode: "Basic", channel: 3, universe: 2, address: 1 }) }),
    ...extra,
  ],
});

describe("stage exports", () => {
  it("patch table lists every fixture by channel with its position and address", () => {
    const rows = patchTable(stageScene().objects);
    expect(rows.map((r) => [r.channel, r.position, r.address])).toEqual([
      [1, "LX1", "1.001"],
      [2, "LX1", "1.010"],
      [3, "LX1", "2.001"],
    ]);
  });
  it("at 1:50 a 10 m platform measures 0.2 m (200 mm) on the page", () => {
    const platform = obj("deck", { size: { width: 10, depth: 2, height: 0.5 }, position: { x: 0, y: 0.25, z: 0 } });
    const { toPage } = layout(stagePlanShapes(stageScene([platform])), 50);
    const left = toPage({ x: -5, y: 0 }),
      right = toPage({ x: 5, y: 0 });
    expect(right.x - left.x).toBeCloseTo(200, 9);
  });
  it("ground plan and section PDFs at 1:50 carry the mark", async () => {
    const plan = await PDFDocument.load(await stagePlanPdf(stageScene()));
    expect(plan.getKeywords()).toContain("scale:1:50");
    expect(plan.getSubject()).toMatch(/^EXACT/);
    const gen = obj("gen", { provenance: "visual only", position: { x: 5, y: 0.5, z: 4 } });
    const visual = await PDFDocument.load(await stagePlanPdf(stageScene([gen])));
    expect(visual.getSubject()).toMatch(/^VISUAL ONLY/);
    const section = await PDFDocument.load(await stageSectionPdf(stageScene()));
    expect(section.getPageCount()).toBe(1);
  });
  it("MVR reads back the same fixture count, channels and addresses, with one GDTF per type", () => {
    const data = rigMvr(stageScene());
    const back = readMvr(data);
    expect(back.fixtures).toHaveLength(3);
    expect(back.fixtures.map((f) => f.channel)).toEqual([1, 2, 3]);
    expect(back.fixtures.map((f) => f.address)).toEqual([1, 10, 513]);
    expect(back.xml).toContain('verMajor="1" verMinor="6"');
    expect(back.files.filter((f) => f.endsWith(".gdtf"))).toHaveLength(3);
    for (const f of back.fixtures) expect(back.files).toContain(f.gdtf);
    const gdtf = unzipSync(unzipSync(data)[back.fixtures[2].gdtf]);
    const description = strFromU8(gdtf["description.xml"]);
    expect(description).toContain('<GDTF DataVersion="1.2">');
    expect(description).toContain('<DMXMode Name="Basic"');
    expect(description.match(/<DMXChannel /g)).toHaveLength(3);
  });
});

describe("stage lens operations", () => {
  beforeEach(resetDatabase);
  it("stores a seating block as one object, a fixture on a bar and the acting area", async () => {
    const { user, scene } = await sceneFor("stage@example.test", "stage");
    const res = await ops(user, scene, [
      { type: "add", object: input("stalls", { kind: "seating_block", group: "people", params: block(), position: { x: 0, y: 1, z: 12 }, size: { width: 2, depth: 2.7, height: 2 } }) },
      { type: "add", object: input("lx1", { kind: "lighting_position", group: "lights", params: { type: "bar", label: "LX1", length: 10, height: 7 }, position: { x: 0, y: 7, z: -2 }, size: { width: 10, depth: 0.1, height: 0.1 } }) },
      { type: "add", object: input("f1", { kind: "fixture", group: "lights", params: fixture() }) },
      { type: "set scene setting", key: "lens-stage", value: settings },
    ]);
    expect(res.status).toBe(200);
    const back = await read(user, scene.id);
    expect(back.objects.filter((o) => o.kind === "seating_block")).toHaveLength(1);
    expect(back.objects.every((o) => o.provenance === "exact")).toBe(true);
    expect(back.settings["lens-stage"]).toEqual(settings);
  });
  it("refuses a fixture on a missing bar", async () => {
    const { user, scene } = await sceneFor("stage2@example.test", "stage");
    const res = await ops(user, scene, [{ type: "add", object: input("f1", { kind: "fixture", group: "lights", params: fixture({ positionId: "nope" }) }) }]);
    expect(res.status).toBe(422);
  });
  it("another user's seat and fixture operations return 404", async () => {
    const { scene } = await sceneFor("stage3@example.test", "stage");
    const other = await registerUser("stage-other@example.test");
    expect((await ops(other, scene, [{ type: "add", object: input("f1", { kind: "fixture", params: fixture({ positionId: null }) }) }])).status).toBe(404);
    expect((await requestAs(other, `/api/scenes/${scene.id}`)).status).toBe(404);
  });
});
