import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Scene } from "../../shared/scene";
import { composeNativeWorld, NATIVE_COMPOSITION_KEY, type NativeComposition } from "../../shared/native/composition";
import { layoutProblem, NATIVE_LAYOUTS, nativeLayoutOps, type NativeLayout } from "../../shared/native/layouts";
import { compileNativeRecipe } from "../../shared/native/recipe";
import { filmSettings } from "../../shared/lens/film/schema";
import { experienceOf, routeVenueViolations } from "../../shared/lens/experience/saved";
import { removePiece } from "../../client/src/lib/native-edits";
import { json as init, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

const json = (body: unknown) => init("POST", body);
const kinds = Object.keys(NATIVE_LAYOUTS) as NativeLayout[];
let user: TestUser, scene: Scene;
const save = (ops: unknown, baseRevision = scene.revision) => requestAs(user, `/api/scenes/${scene.id}/ops`, json({ baseRevision, ops }));
const read = async () => (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
const world = (s: Scene) => s.settings[NATIVE_COMPOSITION_KEY] as NativeComposition;
const add = async (kind: NativeLayout) => {
  const made = nativeLayoutOps(kind, scene, () => crypto.randomUUID());
  const res = await save(made.ops);
  expect(res.status, await res.clone().text()).toBe(200);
  scene = await read();
  return made;
};

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("native-layouts@example.test");
  const project = (await (await requestAs(user, "/api/projects", json({ title: "Layouts", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
  scene = (await (await requestAs(user, `/api/projects/${project.id}/scenes`, json({ title: "Start", bounds: { width: 12, depth: 12, height: 6 } }))).json()) as Scene;
});
afterEach(() => vi.restoreAllMocks());

/** Every part as a box in the world, worked out here from the matrices. All turns are quarter turns. */
function boxes(saved: NativeComposition) {
  const recipes = new Map(saved.definitions.map((d) => [d.id, compileNativeRecipe(d)]));
  return composeNativeWorld(saved).instances.flatMap((i) => (i.definitionId ? recipes.get(i.definitionId)!.features : []).map((f) => {
    const m = i.worldMatrix, at = (axis: number) => m[axis] * f.center[0] + m[4 + axis] * f.center[1] + m[8 + axis] * f.center[2] + m[12 + axis];
    const half = (axis: number) => (Math.abs(m[axis]) * f.size[0] + Math.abs(m[4 + axis]) * f.size[1] + Math.abs(m[8 + axis]) * f.size[2]) / 2;
    return { name: `${i.id}/${f.name}`, min: [0, 1, 2].map((a) => at(a) - half(a)), max: [0, 1, 2].map((a) => at(a) + half(a)) };
  }));
}

describe("starting layouts from the starter kit (#373, #379)", () => {
  it.each(kinds)("saves the %s layout in one revision, inside the scene, with no overlapping parts and no request elsewhere", async (kind) => {
    const outside = vi.spyOn(globalThis, "fetch");
    const before = scene.revision;
    await add(kind);
    expect(scene.revision).toBe(before + 1);
    expect(outside).not.toHaveBeenCalled();
    const parts = boxes(world(scene)), { size } = NATIVE_LAYOUTS[kind];
    for (const p of parts) expect(p.min[1]).toBeGreaterThanOrEqual(-1e-9);
    const span = (axis: number) => Math.max(...parts.map((p) => p.max[axis])) - Math.min(...parts.map((p) => p.min[axis]));
    // The stated size also covers the exhibition's route, which is longer than its walls.
    expect(span(0)).toBeLessThanOrEqual(size.width + 1e-9);
    expect(span(1)).toBeCloseTo(size.height, 9);
    expect(span(2)).toBeLessThanOrEqual(size.depth + 1e-9);
    for (const p of parts) for (const [axis, room] of [[0, size.width], [2, size.depth]] as const) {
      expect(p.min[axis], p.name).toBeGreaterThanOrEqual(-room / 2 - 0.11);
      expect(p.max[axis], p.name).toBeLessThanOrEqual(room / 2 + 0.11);
    }
    parts.forEach((a, i) => parts.slice(i + 1).forEach((b) =>
      expect([0, 1, 2].every((k) => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > 1e-6), `${a.name} and ${b.name} overlap`).toBe(false)));
  });

  it("gives the exhibition a route a visitor can walk, and keeps a plan that was already there", async () => {
    await add("exhibition");
    const plan = experienceOf(scene)!, [route] = plan.routes;
    expect(routeVenueViolations(plan)).toEqual([]);
    expect(route.zoneIds).toEqual([plan.zones[0].id]);
    // The route's own width, checked against every box it passes under the header.
    for (const box of boxes(world(scene)).filter((b) => b.min[1] < 2)) route.points.slice(1).forEach((b, i) => {
      const a = route.points[i];
      const gap = (from: number, to: number, min: number, max: number) => Math.max(min - Math.max(from, to), Math.min(from, to) - max, 0);
      expect(Math.hypot(gap(a.x, b.x, box.min[0], box.max[0]), gap(a.z, b.z, box.min[2], box.max[2])), `${box.name}, leg ${i}`).toBeGreaterThanOrEqual(route.targetWidthM / 2);
    });
    const again = nativeLayoutOps("exhibition", scene, () => crypto.randomUUID());
    expect((again.ops.find((op) => op.type === "set scene setting" && op.key === "lens-experience") as { value: typeof plan }).value.routes[0]).toEqual(route);
  });

  it("builds the corridor from one module, 2 m clear, that changes everywhere at once", async () => {
    await add("corridor");
    const saved = world(scene), wall = saved.definitions.find((d) => d.name === "Corridor wall")!;
    expect(saved.instances.filter((i) => i.definitionId === wall.id)).toHaveLength(9);
    expect(saved.definitions).toHaveLength(2);
    // Down the middle, round the corner and out: 2 m clear is 1 m to each side.
    const path = [[-1, 4], [-1, -2.95], [2, -2.95]];
    for (const box of boxes(saved)) path.slice(1).forEach(([bx, bz], i) => {
      const [ax, az] = path[i], gap = (from: number, to: number, min: number, max: number) => Math.max(min - Math.max(from, to), Math.min(from, to) - max, 0);
      expect(Math.hypot(gap(ax, bx, box.min[0], box.max[0]), gap(az, bz, box.min[2], box.max[2])), `${box.name}, leg ${i}`).toBeGreaterThanOrEqual(1 - 1e-9);
    });
    const taller = { ...saved, revision: saved.revision + 1, definitions: saved.definitions.map((d) => (d.id === wall.id ? { ...d, height: 3, revision: 1 } : d)) };
    expect((await save([{ type: "set scene setting", key: NATIVE_COMPOSITION_KEY, value: taller }])).status).toBe(200);
    // A second change made from the older scene is refused and leaves the first.
    expect((await save([{ type: "set scene setting", key: NATIVE_COMPOSITION_KEY, value: { ...taller, definitions: saved.definitions } }])).status).toBe(409);
    expect(world(await read())).toEqual(taller);
  });

  it("marks two film cameras that look at the table, each with a shot", async () => {
    await add("film");
    const cameras = scene.objects.filter((o) => o.kind === "camera"), { shots } = filmSettings(scene);
    expect(shots.map((s) => [s.number, s.size, s.cameraId])).toEqual([[1, "WS", cameras[0].id], [2, "CU", cameras[1].id]]);
    for (const camera of cameras) {
      const yaw = (camera.rotation.y * Math.PI) / 180, away = (camera.params as { focusDistance: number }).focusDistance;
      // A camera looks along its own -Z.
      expect(camera.position.x - Math.sin(yaw) * away).toBeCloseTo(0.3, 6);
      expect(camera.position.z - Math.cos(yaw) * away).toBeCloseTo(-0.2, 6);
    }
    const again = nativeLayoutOps("film", scene, () => crypto.randomUUID()).ops.find((op) => op.type === "set scene setting" && op.key === "lens-film") as { value: { shots: { number: number }[] } };
    expect(again.value.shots.map((s) => s.number)).toEqual([1, 2, 3, 4]);
  });

  it("takes a piece or the whole layout out again", async () => {
    const { rootId } = await add("corridor");
    const saved = world(scene), end = saved.instances.find((i) => i.definitionId === saved.definitions.find((d) => d.name === "Corridor end")!.id)!;
    const less = removePiece(saved, end.id);
    expect([less.definitions.length, less.instances.length]).toEqual([1, saved.instances.length - 1]);
    const none = removePiece(saved, rootId);
    expect([none.definitions, none.instances]).toEqual([[], []]);
    expect((await save([{ type: "set scene setting", key: NATIVE_COMPOSITION_KEY, value: none }])).status).toBe(200);
  });

  it("says what size a scene needs when a layout does not fit", () => {
    expect(layoutProblem("corridor", { bounds: { width: 4, depth: 12, height: 3 } })).toBe("Game corridor needs a scene of at least 4.2 × 8.1 m, 2.5 m high.");
    for (const kind of kinds) expect(layoutProblem(kind, { bounds: NATIVE_LAYOUTS[kind].size })).toBeNull();
  });
});
