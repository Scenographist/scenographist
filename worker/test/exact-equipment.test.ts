import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { exactRig, exactShape } from "../../shared/equipment/exact";
import { isComponent, stageInventory } from "../../shared/equipment/inventory";
import { placeComponent, PLACEABLE } from "../../shared/equipment/place";
import { ledWallPoint } from "../../shared/lens/film/optics";
import type { LedWallParams } from "../../shared/lens/film/schema";
import { walkSolids } from "../../shared/lens/games/walk";
import { deriveSeats } from "../../shared/lens/stage/sightlines";
import { buildFrozenNativeTake, compileFrozenNativeTake, nativeWorldPoint } from "../../shared/native/frozen-take";
import { compileNativeRecipe } from "../../shared/native/recipe";
import { applyOps, type Scene, type SceneObject } from "../../shared/scene";

const rig = (types: string[]): Scene => types.reduce<Scene>((s, type, i) => applyOps(s, [{ type: "add", object: placeComponent(s, { type }, `${type}-${i}`) }]),
  { id: "s", projectId: "p", title: "Rig", discipline: "stage", revision: 1, settings: {}, bounds: { width: 14, depth: 14, height: 8 }, objects: [] });
const ordered = [...PLACEABLE].sort((a, b) => Number(a.startsWith("light-")) - Number(b.startsWith("light-")));
const source = { projectId: "p", sceneId: "s", takeId: "t", sceneRevision: 1 };
/** World corners of every vertex of an object's exact shape. */
async function points(o: SceneObject, part?: string) {
  const { composition } = exactRig({ id: "s", objects: [o] }, () => true), take = await buildFrozenNativeTake(source, composition, []);
  const { compiled } = await compileFrozenNativeTake(take.manifest, take.digest, async (hash) => take.files.get(hash) ?? null);
  const m = compiled.instances[0].worldMatrix, meshes = compileNativeRecipe(composition!.definitions[0]).meshes!;
  return meshes.filter((x) => !part || x.part === part).flatMap(({ mesh }) => Array.from({ length: mesh.positions.length / 3 }, (_, i) => nativeWorldPoint(m, mesh.positions.slice(i * 3, i * 3 + 3) as [number, number, number])));
}

describe("exact equipment (#1157)", () => {
  it("gives every component an exact shape the take compiler accepts, or a reason", async () => {
    const scene = rig(ordered), { composition, objects, missing } = exactRig(scene, isComponent);
    const take = await buildFrozenNativeTake(source, composition, []);
    const { compiled } = await compileFrozenNativeTake(take.manifest, take.digest, async (hash) => take.files.get(hash) ?? null);
    expect(compiled.instances.every((i) => i.mesh)).toBe(true);
    const made = new Set(Object.values(objects)), refused = new Map(missing.map((m) => [m.id, m.reason]));
    const left = scene.objects.filter((o) => !made.has(o.id) && !refused.has(o.id)).map((o) => o.kind);
    expect(new Set(left)).toEqual(new Set(["camera", "cable", "rigging_point"]));
    expect(new Set(scene.objects.filter((o) => made.has(o.id)).map((o) => o.kind))).toEqual(new Set(["truss", "lighting_position", "seating_block", "masking", "led_wall", "led_screen", "projection_surface"]));
    expect(new Set(missing.map((m) => m.reason))).toEqual(new Set(["There is no exact loudspeaker model yet", "There is no exact projector model yet", "There is no exact light model yet", "There is no exact hoist model yet",
      "There is no exact model of this equipment yet", "There is no exact model of a person yet", "A gauze needs a see-through material, which the still renderer does not have"]));
    const rows = new Map(stageInventory(scene, () => true).map((r) => [r.id, r]));
    for (const o of scene.objects) expect(rows.get(o.id)!.render, o.kind).toBe(made.has(o.id) ? "exact" : refused.has(o.id) ? "stand-in" : "not drawn");
  });
  it("shares one definition between equal pieces, and passes over hidden and modelled ones", () => {
    const scene = rig(["masking-leg", "masking-leg", "fill", "fill"].map((t) => (t === "fill" ? ordered.find((k) => /speaker|fill/.test(k))! : t)));
    scene.objects[2].visible = false; scene.objects[3].asset = "u/x.glb";
    const { composition, missing } = exactRig(scene, isComponent);
    expect(composition!.instances).toHaveLength(2);
    expect(composition!.definitions).toHaveLength(1);
    expect(missing).toEqual([]);
  });
  it("puts a turned truss exactly in its box", async () => {
    const o = { ...rig([ordered.find((t) => t.includes("tower"))!]).objects[0], position: { x: 1, y: 3, z: -2 }, rotation: { x: 0, y: 0, z: 90 } }, all = await points(o);
    const span = (k: number) => [Math.min(...all.map((p) => p[k])), Math.max(...all.map((p) => p[k]))];
    [[1, o.size.height], [3, o.size.width], [-2, o.size.depth]].forEach(([middle, long], k) => { expect(span(k)[0]).toBeCloseTo(middle - long / 2, 6); expect(span(k)[1]).toBeCloseTo(middle + long / 2, 6); });
  });
  it("puts each seat under the eye the sightlines use", async () => {
    const o = rig(["seating"]).objects[0];
    o.rotation = { x: 0, y: 30, z: 0 }; o.params = { ...o.params, floorLevel: 0.5 };
    const seats = deriveSeats(o), all = await points(o, "seats"), each = all.length / seats.length;
    seats.forEach((s, i) => {
      const own = all.slice(i * each, i * each + 24), mean = (k: number) => own.reduce((v, p) => v + p[k], 0) / 24;
      expect(mean(0)).toBeCloseTo(s.eye.x, 6); expect(mean(2)).toBeCloseTo(s.eye.z, 6);
      expect(Math.min(...own.map((p) => p[1]))).toBeCloseTo(s.floor, 6);
    });
  });
  it.each([60, 180, 300])("puts a curved LED wall of %i degrees on the surface the camera check uses", async (arc) => {
    const start = rig(["led-wall"]).objects[0], params = { ...(start.params as LedWallParams), arc }, all = await points({ ...start, params });
    for (const t of [-arc / 2, 0, arc / 2]) for (const h of [0, params.height]) {
      const p = ledWallPoint({ ...start }, params, t, h);
      // ledWallCentre reads the object's own height only.
      expect(Math.min(...all.map((q) => Math.hypot(q[0] - p.x, q[1] - p.y, q[2] - p.z)))).toBeLessThan(1e-6);
    }
  });
  it("says why a screen or wall that cannot be exact is not", () => {
    const o = rig([ordered.find((t) => t.startsWith("led-") && t !== "led-wall")!]).objects[0];
    expect(exactShape({ ...o, size: { ...o.size, width: o.size.width + 0.1 } })).toEqual({ reason: "Its cabinets do not fill the screen evenly" });
    expect(exactShape({ ...rig(["masking-leg"]).objects[0], size: { width: 200, height: 1, depth: 0.05 } })).toMatchObject({ reason: expect.stringMatching(/cannot be built/) });
  });
  it("lets somebody walk inside a curved screen but not through it", () => {
    const settings = { "native-composition": { version: 1, units: "m", id: "w", revision: 0, definitions: [{ version: 1, units: "m", id: "c", revision: 0, name: "C", kind: "curved_screen", width: 8, height: 3, depth: 0.1, arc: 180 }],
      instances: [{ id: "i", definitionId: "c", parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], locked: false, materialOverrides: {} }] } };
    const inside = (x: number, z: number) => walkSolids({ objects: [], settings }).some((s) => Math.abs((x - s.x) * s.u.x + (z - s.z) * s.u.z) <= s.halfU && Math.abs((x - s.x) * s.v.x + (z - s.z) * s.v.z) <= s.halfV);
    // The half ring is 4 m in radius and centred front to back, so its centre is at z = 2.
    expect(inside(0, 1)).toBe(false);
    for (const t of [-80, -30, 0, 45, 85]) expect(inside(4.05 * Math.sin((t * Math.PI) / 180), 2 - 4.05 * Math.cos((t * Math.PI) / 180)), String(t)).toBe(true);
  });
});
