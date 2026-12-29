// The 2.00 → 2.20 m aperture reaches every geometry file, not only IFC (#543).
import { describe, expect, it } from "vitest";
import type { Scene, SceneObject } from "../../shared/scene";
import { closedWindows, openingCuts, uncutOpenings } from "../../shared/lens/games/doorways";
import { writeCollisionGlb } from "../services/export/collision";
import { writeDxf } from "../services/export/dxf";
import { readGlbJson, writeLayoutGlb } from "../services/export/glb";
import { planPackage } from "../services/export/manifest";
import { contributor, type ExportContext, type PackKind } from "../services/export/registry";
import "../services/export/contributors";
import { writeLayoutUsda } from "../services/export/usda";
import { obj } from "./lens-helpers";

type P = number[];
const frame = (over: Partial<SceneObject> = {}) => obj("frame", { kind: "wall", params: {}, size: { width: 3, depth: 0.1, height: 2 }, position: { x: 4, y: 1, z: -3 }, ...over });
const aperture = (width: number, over: Partial<SceneObject> = {}) =>
  obj("aperture", { name: "Aperture", kind: "opening", parentId: "frame", params: { type: "window" }, size: { width, depth: 0.1, height: 1.5 }, position: { x: 4, y: 1, z: -3 }, ...over });
const scene = (objects: SceneObject[]): Scene => ({ id: "s", projectId: "p", title: "Frame", discipline: "interior", revision: 2, bounds: { width: 20, depth: 20, height: 5 }, settings: {}, objects });

/** Volume by the divergence theorem, and whether every directed edge is met once from the other side. */
function solid(faces: P[][]) {
  let six = 0;
  const edges = new Map<string, number>();
  const key = (p: P) => p.map((v) => Math.round(v * 1e5)).join();
  for (const f of faces) {
    f.forEach((p, i) => { const q = f[(i + 1) % f.length], [a, b] = [key(p), key(q)]; edges.set(`${a}>${b}`, (edges.get(`${a}>${b}`) ?? 0) + 1); edges.set(`${b}>${a}`, (edges.get(`${b}>${a}`) ?? 0) - 1); });
    for (let i = 1; i + 1 < f.length; i++) {
      const [a, b, c] = [f[0], f[i], f[i + 1]];
      six += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
  }
  return { volume: six / 6, closed: Array.from(edges.values()).every((n) => n === 0) };
}
/** The faces the DXF text holds, in metres. */
function dxfFaces(text: string) {
  const lines = text.split("\n"), faces: P[][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]);
    if (code === 0 && lines[i + 1] === "3DFACE") faces.push([[], [], [], []]);
    else if (faces.length && code >= 10 && code < 34) faces[faces.length - 1][code % 10][Math.floor(code / 10) - 1] = Number(lines[i + 1]);
  }
  return faces;
}
/** The one mesh in the USD text, in its unit frame. */
function usdFaces(text: string) {
  const points = Array.from(text.match(/point3f\[\] points = \[(.*)\]/)![1].matchAll(/\(([^)]*)\)/g), (m) => m[1].split(",").map(Number));
  const indices = text.match(/faceVertexIndices = \[(.*)\]/)![1].split(",").map(Number);
  let at = 0;
  return text.match(/faceVertexCounts = \[(.*)\]/)![1].split(",").map(Number).map((n) => indices.slice(at, at += n).map((k) => points[k]));
}
function glbVolume(glb: Uint8Array, id: string) {
  const json = readGlbJson(glb), view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength), start = 28 + view.getUint32(12, true);
  const node = json.nodes.find((n: { extras: { id?: string } }) => n.extras.id === id), a = json.accessors[json.meshes[node.mesh].primitives[0].attributes.POSITION];
  const p = Array.from({ length: a.count }, (_, i) => [0, 1, 2].map((k) => view.getFloat32(start + json.bufferViews[a.bufferView].byteOffset + (i * 3 + k) * 4, true) * node.scale[k]));
  return solid(Array.from({ length: p.length / 3 }, (_, i) => p.slice(i * 3, i * 3 + 3)));
}

describe.each([["flat", 0], ["turned", 35]])("a %s frame", (_name, y) => {
  it.each([[2, 0.3], [2.2, 0.27]])("with a %s m aperture is %s m³ and closed in GLB, DXF and USD", (width, m3) => {
    const s = scene([frame({ rotation: { x: 0, y, z: 0 } }), aperture(width, { rotation: { x: 0, y, z: 0 } })]);
    for (const got of [solid(dxfFaces(writeDxf(s, true))), glbVolume(writeLayoutGlb(s, true, "openings"), "frame")]) {
      expect(got.volume).toBeCloseTo(m3, 4);
      expect(got.closed).toBe(true);
    }
    const usd = writeLayoutUsda(s, false, true), mesh = solid(usdFaces(usd));
    expect(mesh.volume * 3 * 2 * 0.1).toBeCloseTo(m3, 8);
    expect(mesh.closed).toBe(true);
    expect(usd).toContain("xformOp:scale = (300, 200, 10)");
    // The opening keeps its identity, place and size, and draws nothing.
    expect(usd).toMatch(/def Xform "aperture"[\s\S]*scenographist:opensWall = "frame"/);
    expect(usd).not.toContain('def Cube "aperture"');
  });
});

it("cuts a wall drawn along Z the same way", () => {
  const s = scene([frame({ size: { width: 0.1, depth: 3, height: 2 } }), aperture(2.2, { size: { width: 0.1, depth: 2.2, height: 1.5 } })]);
  expect(solid(dxfFaces(writeDxf(s, true)))).toEqual({ volume: expect.closeTo(0.27, 6), closed: true });
  expect(solid(usdFaces(writeLayoutUsda(s, false, true)))).toEqual({ volume: expect.closeTo(0.27 / 0.6, 8), closed: true });
});

it("keeps a niche and an opening with no wall of its own whole, and names them in every pack", () => {
  const niche = aperture(2, { id: "niche", name: "Niche", size: { width: 2, depth: 0.05, height: 1.5 }, position: { x: 4, y: 1, z: -2.975 } });
  const loose = aperture(2, { id: "loose", name: "Loose", parentId: null });
  const s = scene([frame(), niche, loose]);
  expect(openingCuts(s.objects).walls.size).toBe(0);
  expect(uncutOpenings(s.objects).map((o) => o.id)).toEqual(["niche", "loose"]);
  const says = (kind: PackKind, extras: Record<string, unknown>) => planPackage(s, kind, extras).warnings.filter((w) => w.startsWith("Niche, Loose: not cut out"));
  expect(says("stage", { "dxf-stage": true })).toHaveLength(1);
  expect(says("bim", { "dxf-bim": true })).toHaveLength(1);
  expect(says("previs", { "usd-previs": { cut: true } })).toHaveLength(1);
  expect(says("engine", { "engine-collision": { target: "godot4", profile: 3 }, "engine-manifest": { target: "godot4", profile: 3 } })).toHaveLength(1);
  // Packages planned before this profile say what they said then.
  expect(says("stage", {})).toHaveLength(0);
});

it("lets a player see through a window and not walk through it, and says so", async () => {
  const s = scene([frame(), aperture(2.2)]);
  const extra = { target: "godot4", profile: 3 };
  expect(writeCollisionGlb(s, extra)).toEqual(writeCollisionGlb(scene([frame()]), extra));
  expect(planPackage(s, "engine", { "engine-collision": extra, "engine-manifest": extra }).warnings).toContain("1 window is open in scene.glb and closed in collision.glb, so a player sees through and cannot pass.");
  const manifest = JSON.parse(String(await contributor("engine-manifest")!.write("engine/manifest.json", s, extra, {} as ExportContext)));
  expect(manifest.objects.find((o: { id: string }) => o.id === "frame").collision).toMatchObject({ closedOpenings: ["aperture"] });
  expect(manifest.objects.find((o: { id: string }) => o.id === "aperture")).toMatchObject({ opensWall: "frame", collision: null });
});

it("writes a package queued before this profile as it was, and changes nothing without an opening", async () => {
  const s = scene([frame(), aperture(2.2)]), plain = scene([frame()]);
  const written = async (id: string, path: string, options: Record<string, unknown>, of = s) => {
    const ctx = { userId: "u", sceneId: of.id, scene: of, options, env: {} } as unknown as ExportContext, writer = contributor(id)!;
    return writer.write(path, of, await writer.load!(ctx), ctx);
  };
  for (const [id, path, legacy] of [["dxf-stage", "stage/layout.dxf", writeDxf(s)], ["dxf-bim", "bim/scene.dxf", writeDxf(s)], ["usd-previs", "previs/layout.usda", writeLayoutUsda(s)]] as const) {
    expect(await written(id, path, {})).toBe(legacy);
    expect(await written(id, path, { openingWriterProfile: 1 })).not.toBe(legacy);
    expect(await written(id, path, { openingWriterProfile: 1 }, plain)).toBe(await written(id, path, {}, plain));
  }
  expect(await written("glb-engine", "engine/scene.glb", { target: "godot4", engineWriterProfile: 2 })).toEqual(writeLayoutGlb(s, true, true));
  expect(await written("glb-engine", "engine/scene.glb", { target: "godot4", engineWriterProfile: 3 })).toEqual(writeLayoutGlb(s, true, "openings"));
});

describe("a wall with very many openings", () => {
  const wall = (over: Partial<SceneObject> = {}) => frame({ size: { width: 200, depth: 0.2, height: 50 }, position: { x: 0, y: 25, z: 0 }, ...over });
  const at = (i: number, x: number, y: number, width: number, height: number) =>
    aperture(width, { id: `w${i}`, name: `W${i}`, size: { width, depth: 0.2, height }, position: { x, y, z: 0 } });
  /** Repeatable numbers from 0 to 1. */
  const random = (seed: number) => () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };

  it("writes 499 unaligned windows, the most a scene holds, closed and small", () => {
    const next = random(7), size = 1.4;
    // One window in each 6 x 3.3 m bay, so none overlap and the volume is known.
    const windows = Array.from({ length: 499 }, (_, i) => at(i, -99 + (i % 33) * 6 + 0.6 + next() * 4.7, Math.floor(i / 33) * 3.1 + 0.8 + next() * 1.6, 1, size));
    const s = scene([wall(), ...windows]), m3 = (200 * 50 - 499 * size) * 0.2;
    expect(openingCuts(s.objects).doors.size).toBe(499);
    const glb = writeLayoutGlb(s, true, "openings"), dxf = writeDxf(s, true), usd = writeLayoutUsda(s, false, true);
    for (const bytes of [glb.byteLength, dxf.length, usd.length]) expect(bytes).toBeLessThan(12e6);
    // glTF holds 32-bit floats: over 200 m that is good to about a hundredth of a cubic metre here.
    expect(glbVolume(glb, "frame").volume).toBeCloseTo(m3, 1);
    expect(solid(dxfFaces(dxf))).toEqual({ volume: expect.closeTo(m3, 2), closed: true });
    expect(solid(usdFaces(usd))).toEqual({ volume: expect.closeTo(m3 / (200 * 50 * 0.2), 6), closed: true });
  });

  it("keeps a lattice of more than 10,000 pieces whole and names it", () => {
    const bars = Array.from({ length: 300 }, (_, i) => i < 150 ? at(i, -99 + i * 1.3, 25, 0.5, 49) : at(i, 0, 0.7 + (i - 150) * 0.32, 199, 0.1));
    const s = scene([wall(), ...bars]);
    expect(openingCuts(s.objects).walls.size).toBe(0);
    expect(writeDxf(s, true)).toBe(writeDxf(s));
    expect(planPackage(s, "bim", { "dxf-bim": true }).warnings.some((w) => w.startsWith("W0, W1, W2, W3, W4 and 295 more: not cut out") && w.includes("10,000 pieces"))).toBe(true);
  });

  it("does not call a window closed when it lies in a door's hole", async () => {
    const door = aperture(2, { id: "door", name: "Door", params: { type: "door" }, size: { width: 2, depth: 0.1, height: 1.8 }, position: { x: 4, y: 0.9, z: -3 } });
    const inside = aperture(1, { id: "inside", size: { width: 1, depth: 0.1, height: 1 } });
    const across = aperture(1, { id: "across", size: { width: 1, depth: 0.1, height: 1 }, position: { x: 5, y: 1, z: -3 } });
    expect(Array.from(closedWindows([frame(), door, inside, across]))).toEqual([["across", "frame"]]);
    const extra = { target: "godot4", profile: 3 }, s = scene([frame(), door, inside]);
    expect(planPackage(s, "engine", { "engine-collision": extra, "engine-manifest": extra }).warnings.some((w) => w.includes("closed in collision.glb"))).toBe(false);
    const manifest = JSON.parse(String(await contributor("engine-manifest")!.write("engine/manifest.json", s, extra, {} as ExportContext)));
    expect(manifest.objects.find((o: { id: string }) => o.id === "frame").collision).not.toHaveProperty("closedOpenings");
  });
});
