import { beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { resetDatabase, registerUser, requestAs } from "./helpers";
import { input, obj, ops, read, sceneFor } from "./lens-helpers";
import {
  cameraOptics,
  fieldOfView,
  frustumCorners,
  gateCrop,
  inFrustum,
  ledWallCoverage,
  ledWallExtent,
} from "../../shared/lens/film/optics";
import type { CameraParams, Shot } from "../../shared/lens/film/schema";
import { camerasUsda } from "../../shared/export/usd";
import { filmPlanPdf, shotListPdf, filmPlanShapes } from "../../shared/export/plans";
import { layout, provenanceMark } from "../../shared/export/drawing";
import type { Scene } from "../../shared/scene";

const ff: CameraParams = {
  sensorFormat: "Full frame 3:2",
  sensorWidth: 36,
  sensorHeight: 24,
  focalLength: 50,
  focusDistance: 5,
  aperture: 2.8,
  aspect: "16:9",
};
const cameraObject = (id = "cam", over = {}) =>
  input(id, {
    kind: "camera",
    group: "cameras",
    params: ff,
    position: { x: 0, y: 1.6, z: 6 },
    size: { width: 0.3, height: 0.3, depth: 0.5 },
    ...over,
  });
const shot = (over: Partial<Shot> = {}): Shot => ({
  id: "s1",
  number: 1,
  cameraId: "cam",
  size: "WS",
  lens: 50,
  cameraHeight: 1.6,
  movement: "static",
  notes: "",
  thumbnail: null,
  dolly: null,
  ...over,
});

describe("film optics", () => {
  it("field of view is 2·atan(gate / 2f)", () => {
    expect(fieldOfView(36, 50)).toBeCloseTo(39.5978, 3);
    expect(fieldOfView(36, 18)).toBeCloseTo(90, 6);
    expect(cameraOptics(ff).horizontal).toBeCloseTo((2 * Math.atan(36 / 100) * 180) / Math.PI, 9);
  });
  it("crops the gate to the aspect ratio", () => {
    expect(gateCrop(36, 24, 2.39)).toEqual({ width: 36, height: 36 / 2.39 });
    expect(gateCrop(24.89, 18.66, 16 / 9).height).toBeCloseTo(14.0, 2);
    expect(gateCrop(36, 24, 4 / 3)).toEqual({ width: 32, height: 24 });
  });
  it("frustum corners at a distance", () => {
    const c = frustumCorners({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }, ff, 10);
    expect(c[1].x).toBeCloseTo(3.6, 9);
    expect(c[1].y).toBeCloseTo(-2.025, 9);
    expect(c[1].z).toBeCloseTo(-10, 9);
    // Turning 90° about Y looks down -X.
    const turned = frustumCorners({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 90, z: 0 } }, ff, 10);
    expect(turned[0].x).toBeCloseTo(-10, 9);
    expect(inFrustum({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }, ff, { x: 0, y: 0, z: -3 })).toBe(true);
    expect(inFrustum({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }, ff, { x: 0, y: 0, z: 3 })).toBe(false);
  });
  it("LED wall coverage: a tall half-cylinder fills the frame", () => {
    const params = { radius: 5, height: 10, arc: 180 };
    const e = ledWallExtent(params);
    const wall = { position: { x: 0, y: 5, z: (e.zMin + e.zMax) / 2 }, size: { width: e.width, depth: e.depth, height: 10 }, rotation: { x: 0, y: 0, z: 0 } };
    const result = ledWallCoverage({ position: { x: 0, y: 5, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }, ff, wall, params);
    expect(result.frame).toBe(1);
    expect(result.leavesWall).toBe(false);
    expect(result.wall).toBeGreaterThan(0);
  });
  it("LED wall coverage: a 20° arc covers the columns within ±10°", () => {
    const params = { radius: 5, height: 10, arc: 20 };
    const e = ledWallExtent(params);
    const wall = { position: { x: 0, y: 5, z: (e.zMin + e.zMax) / 2 }, size: { width: e.width, depth: e.depth, height: 10 }, rotation: { x: 0, y: 0, z: 0 } };
    const result = ledWallCoverage({ position: { x: 0, y: 5, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }, ff, wall, params);
    // tan(10°) / tan(hfov/2) = 0.1763 / 0.36 = 0.49 of the frame width.
    expect(result.frame).toBeCloseTo(0.49, 1);
    expect(result.leavesWall).toBe(true);
  });
});

describe("film lens operations", () => {
  beforeEach(resetDatabase);
  it("stores a camera with its params and the exact tag", async () => {
    const { user, scene } = await sceneFor("film@example.test", "film");
    const res = await ops(user, scene, [{ type: "add", object: cameraObject() }]);
    expect(res.status).toBe(200);
    const back = await read(user, scene.id);
    expect(back.objects[0].params).toEqual(ff);
    expect(back.objects[0].provenance).toBe("exact");
  });
  it("refuses provenance sent by the client", async () => {
    const { user, scene } = await sceneFor("film2@example.test", "film");
    const res = await ops(user, scene, [{ type: "add", object: { ...cameraObject(), provenance: "exact" } }]);
    expect(res.status).toBe(400);
  });
  it("stores shots, refuses a shot naming a missing camera, and a camera removal that orphans a shot", async () => {
    const { user, scene } = await sceneFor("film3@example.test", "film");
    expect((await ops(user, scene, [{ type: "add", object: cameraObject() }])).status).toBe(200);
    const ok = await ops(user, scene, [{ type: "set scene setting", key: "lens-film", value: { shots: [shot()] } }], scene.revision + 1);
    expect(ok.status).toBe(200);
    const missing = await ops(user, scene, [{ type: "set scene setting", key: "lens-film", value: { shots: [shot({ cameraId: "nope" })] } }], scene.revision + 2);
    expect(missing.status).toBe(422);
    expect(((await missing.json()) as { details: { code: string }[] }).details[0].code).toBe("invalid-reference");
    const orphan = await ops(user, scene, [{ type: "remove", id: "cam" }], scene.revision + 2);
    expect(orphan.status).toBe(422);
    const back = await read(user, scene.id);
    expect((back.settings["lens-film"] as { shots: Shot[] }).shots[0].cameraId).toBe("cam");
  });
  it("refuses a thumbnail key outside the owner's prefix", async () => {
    const { user, scene } = await sceneFor("film4@example.test", "film");
    await ops(user, scene, [{ type: "add", object: cameraObject() }]);
    const res = await ops(user, scene, [{ type: "set scene setting", key: "lens-film", value: { shots: [shot({ thumbnail: "users/someone-else/x.png" })] } }], scene.revision + 1);
    expect(res.status).toBe(400);
    const own = await ops(user, scene, [{ type: "set scene setting", key: "lens-film", value: { shots: [shot({ thumbnail: `users/${user.id}/x.png` })] } }], scene.revision + 1);
    expect(own.status).toBe(200);
  });
  it("accepts a set piece standing inside an LED volume", async () => {
    const { user, scene } = await sceneFor("film6@example.test", "film");
    const wall = input("wall", {
      kind: "led_wall",
      params: { radius: 6, height: 4, arc: 180 },
      position: { x: 0, y: 2, z: -3 },
      size: { width: 12, depth: 6, height: 4 },
    });
    const platform = input("plat", { position: { x: 0, y: 0.25, z: 0 }, size: { width: 4, depth: 3, height: 0.5 } });
    expect((await ops(user, scene, [{ type: "add", object: wall }, { type: "add", object: platform }])).status).toBe(200);
  });
  it("another user's camera and shot operations return 404", async () => {
    const { scene } = await sceneFor("film5@example.test", "film");
    const other = await registerUser("film-other@example.test");
    expect((await ops(other, scene, [{ type: "add", object: cameraObject() }])).status).toBe(404);
    expect((await requestAs(other, `/api/scenes/${scene.id}`)).status).toBe(404);
  });
});

const filmScene = (extra: Scene["objects"] = []): Scene => ({
  id: "scn",
  projectId: "p",
  title: "Night market",
  discipline: "film",
  bounds: { width: 20, depth: 20, height: 8 },
  revision: 1,
  settings: { "lens-film": { shots: [shot()] } },
  objects: [
    obj("cam", { kind: "camera", group: "cameras", params: ff, position: { x: 0, y: 1.6, z: 6 } }),
    obj("platform", { size: { width: 10, depth: 2, height: 0.4 }, position: { x: 0, y: 0.2, z: 0 } }),
    ...extra,
  ],
});

describe("film exports", () => {
  it("writes a one-page plan PDF with a scale bar in the Workers pool", async () => {
    const bytes = await filmPlanPdf(filmScene(), "cam", 50);
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getSubject()).toMatch(/^EXACT/);
    expect(pdf.getKeywords()).toContain("scale:1:50");
  });
  it("a 10 m platform measures 200 mm on the page at 1:50", () => {
    const shapes = filmPlanShapes(filmScene());
    const { toPage } = layout(shapes, 50);
    expect(toPage({ x: 5, y: 0 }).x - toPage({ x: -5, y: 0 }).x).toBeCloseTo(200, 9);
  });
  it("marks a plan with a generated object visual only", async () => {
    const generated = obj("gen", { provenance: "visual only", asset: "users/u/models/j.glb", position: { x: 5, y: 0.5, z: -5 } });
    const bytes = await filmPlanPdf(filmScene([generated]));
    expect((await PDFDocument.load(bytes)).getSubject()).toMatch(/^VISUAL ONLY/);
    expect(provenanceMark(filmScene().objects)).toBe("exact");
  });
  it("writes the shot list PDF", async () => {
    const pdf = await PDFDocument.load(await shotListPdf(filmScene()));
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getTitle()).toContain("shot list");
  });
  it("writes one USD camera per scene camera that reads back the same optics", () => {
    const scene = filmScene([obj("cam2", { name: "B camera", kind: "camera", group: "cameras", params: { ...ff, focalLength: 85, sensorFormat: "Super 35 (4-perf)", sensorWidth: 24.89, sensorHeight: 18.66, aspect: "2.39:1" } })]);
    const usda = camerasUsda(scene);
    expect(usda.startsWith("#usda 1.0")).toBe(true);
    expect(usda).toContain("metersPerUnit = 0.01");
    const cameras = Array.from(usda.matchAll(/def Camera "([^"]+)"[\s\S]*?\n {4}\}/g));
    expect(cameras).toHaveLength(2);
    const focal = cameras.map((c) => Number(/float focalLength = ([\d.]+)/.exec(c[0])![1]));
    expect(focal).toEqual([50, 85]);
    const width = Number(/float scenographist:sensorWidth = ([\d.]+)/.exec(cameras[1][0])![1]);
    expect(width).toBe(24.89);
    expect(Number(/float horizontalAperture = ([\d.]+)/.exec(cameras[1][0])![1])).toBeCloseTo(24.89, 6);
    expect(usda).toContain('scenographistProvenance = "exact"');
  });
});

// Package planning measures the same PDF writer before the queue writes it.
it("keeps PDF bytes stable when planning and writing occur at different times", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2026-12-08T09:00:00Z"));
    const scene = filmScene();
    const plan = await filmPlanPdf(scene);
    const shots = await shotListPdf(scene);
    vi.setSystemTime(new Date("2026-12-08T18:45:29Z"));
    expect(await filmPlanPdf(scene)).toEqual(plan);
    expect(await shotListPdf(scene)).toEqual(shots);
    const doc = await PDFDocument.load(plan, { updateMetadata: false });
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getCreationDate()).toBeUndefined();
    expect(doc.getModificationDate()).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
