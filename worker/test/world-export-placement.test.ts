/**
 * World placement in exported handoffs (#148, #12). A frozen, synthetic world
 * with asymmetric geometry and a non-trivial placement (metric scale, ground
 * offset, yaw and both flip conventions), exported through the normal flow
 * (export request → queue → R2) from a saved take. Every stored file that
 * declares a world or a collider is read back independently of the writers.
 *
 * The world's frame is recomputed here by hand from the documented order
 * (`worldFrameGroup`: scale, then the upright flip about X, then yaw about +Y,
 * then the ground lift, inside the object's box centre). No writer function
 * is used to form the expectation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { PackageReadiness } from "../services/export/readiness";
import { worldPlacementWarnings } from "../services/export/manifest";
import type { PlannedFile } from "../services/export/registry";
import { readGlbJson } from "../services/export/glb";
import { newWorldObject, type WorldParams } from "../../shared/world";
import type { Scene } from "../../shared/scene";
import { primitive } from "./scene-fixtures";
import { providerGlb } from "./fixtures/provider-assets";

type Vec = [number, number, number];
/** Asymmetric file-frame points: no axis or sign permutation maps the set onto itself. */
const POINTS: Vec[] = [[1, 0, 0], [0, 2, 0], [0, 0, 3], [-0.5, 0.25, 1.5]];
function plyOf(points: Vec[]) {
  const header = new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\nelement vertex ${points.length}\nproperty float x\nproperty float y\nproperty float z\nend_header\n`);
  const body = new DataView(new ArrayBuffer(points.length * 12));
  points.forEach((p, i) => p.forEach((v, j) => body.setFloat32(i * 12 + j * 4, v, true)));
  const out = new Uint8Array(header.length + body.byteLength);
  out.set(header);
  out.set(new Uint8Array(body.buffer), header.length);
  return out;
}
function readPly(bytes: Uint8Array): Vec[] {
  const text = new TextDecoder("latin1").decode(bytes);
  const end = text.indexOf("end_header\n") + "end_header\n".length;
  const n = Number(/element vertex (\d+)/.exec(text)![1]);
  const view = new DataView(bytes.buffer, bytes.byteOffset + end, n * 12);
  return Array.from({ length: n }, (_, i) => [0, 1, 2].map((j) => view.getFloat32(i * 12 + j * 4, true)) as Vec);
}
/** Independent reference: scene metres for a file-frame point. */
function placed(p: Vec, o: { position: { x: number; y: number; z: number }; size: { height: number } }, w: Pick<WorldParams, "metricScale" | "groundOffset" | "flipY" | "yaw">): Vec {
  const s = w.metricScale ?? 1, flip = w.flipY ?? true, g = w.groundOffset ?? 0, yaw = ((w.yaw ?? 0) * Math.PI) / 180;
  let [x, y, z] = p.map((v) => v * s);
  if (flip) [y, z] = [-y, -z]; // 180° about X
  [x, z] = [x * Math.cos(yaw) + z * Math.sin(yaw), -x * Math.sin(yaw) + z * Math.cos(yaw)]; // about +Y
  const lift = -o.size.height / 2 + (flip ? g : -g);
  return [o.position.x + x, o.position.y + lift + y, o.position.z + z];
}

let user: TestUser, scene: Scene, sent: { body: QueueBody }[];
const SPLAT = () => `users/${user.id}/worlds/scan/job-scan/splat.ply`;
const COLLIDER = () => `users/${user.id}/worlds/scan/job-scan/collider.glb`;
const PLACEMENT = { metricScale: 1.7, groundOffset: -0.42, yaw: 30 } as const;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("world-export@example.invalid");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "World export", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Synthetic terrace", bounds: { width: 20, depth: 12, height: 8 } }))).json()) as Scene;
  await env.BUCKET.put(SPLAT(), plyOf(POINTS));
  await env.BUCKET.put(COLLIDER(), providerGlb("Synthetic collider"));
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...([...messages] as { body: QueueBody }[]));
    return {} as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

const current = async () => (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
async function setOps(ops: unknown[]) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops }));
  expect(res.status, await res.clone().text()).toBe(200);
  scene = await current();
}
function batch(bodies: QueueBody[]) {
  const messages = bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
  return { queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>;
}
async function exportPack(kind: "previs" | "engine", takeId: string) {
  sent = [];
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind, options: { takeId } }));
  expect(res.status, await res.clone().text()).toBe(202);
  const { id } = (await res.json()) as { id: string };
  await handleQueueBatch(batch(sent.map((m) => m.body)), env);
  const readiness = (await (await requestAs(user, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
  const files = new Map<string, Uint8Array>();
  for (const f of readiness.files) {
    const object = await env.BUCKET.get(`users/${user.id}/exports/${id}/${f.path}`);
    if (object) files.set(f.path, new Uint8Array(await object.arrayBuffer()));
  }
  return { id, readiness, files };
}
const text = (b: Uint8Array) => new TextDecoder("latin1").decode(b);

describe.each([true, false])("world placement in a frozen handoff, flipY %s (#148, #12)", (flipY) => {
  it("copies the splat in its file frame and records no placement; the engine collider is not the world's", async () => {
    const world = newWorldObject("scan", scene.bounds, "Terrace scan", {
      source: "scan", state: "succeeded", splatKey: SPLAT(), splatFormat: "ply", colliderKey: COLLIDER(), pointCount: POINTS.length, ...PLACEMENT, flipY,
    });
    world.position = { x: 2.5, y: 4, z: -1.25 };
    await setOps([
      { type: "add", object: world },
      { type: "add", object: primitive("box", "deck", { name: "Deck", group: "set", position: { x: 0, y: 0.2, z: 0 }, size: { width: 8, height: 0.4, depth: 4 } }) },
    ]);
    const stored = scene.objects.find((o) => o.id === "scan")!;
    expect(stored.provenance).toBe("visual only");
    const params = stored.params as WorldParams;
    expect(params).toMatchObject({ ...PLACEMENT, flipY });
    const take = (await (await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "World pass" }))).json()) as { id: string };

    // Independent reference for the placed scan: the frame actually changes every point.
    const reference = POINTS.map((p) => placed(p, stored, params));
    for (const [i, r] of reference.entries()) expect(Math.hypot(r[0] - POINTS[i][0], r[1] - POINTS[i][1], r[2] - POINTS[i][2])).toBeGreaterThan(0.5);

    const previs = await exportPack("previs", take.id);
    const engine = await exportPack("engine", take.id);

    // Previs: the world plate is the stored PLY, byte for byte, in the file's own frame.
    const plate = previs.files.get("previs/world/scan.ply")!;
    expect(plate).toEqual(plyOf(POINTS));
    expect(readPly(plate)).toEqual(POINTS);
    expect(previs.readiness.files.find((f) => f.path === "previs/world/scan.ply")).toMatchObject({ state: "ready", fidelity: "visual_only" });
    // No stored file in either package carries the placement or the world's own collider.
    const all = [...previs.files, ...engine.files];
    for (const [path, bytes] of all) {
      if (path.endsWith(".ply") || path === "package-info.json") continue;
      const t = text(bytes);
      for (const field of ["metricScale", "groundOffset", "flipY", "yaw", "metric_scale", "ground_plane"]) expect(t, `${path} ${field}`).not.toContain(field);
    }
    // The previs package details say so: they repeat the warning, which names the values the plate was not given.
    const { limitations } = JSON.parse(text(previs.files.get("package-info.json")!)) as { limitations: string[] };
    expect(limitations.some((l) => l.includes("yaw") && l.includes(stored.name))).toBe(true);
    expect(all.some(([, b]) => text(b).includes("Synthetic collider"))).toBe(false);
    // The USD layout leaves the world out (it is not a box).
    expect(text(previs.files.get("previs/layout.usda")!)).not.toMatch(/\bscan\b/);

    // Engine: collision.glb and the manifest must describe the same colliders.
    const manifest = JSON.parse(text(engine.files.get("engine/manifest.json")!));
    expect(manifest).toMatchObject({ units: "metres", upAxis: "Y", handedness: "right" });
    expect(manifest.objects.map((o: { id: string }) => o.id)).toEqual(["deck"]);
    const glb = readGlbJson(engine.files.get("engine/collision.glb")!);
    const nodes = (glb.nodes as { name: string }[]).map((n) => n.name);
    const declared = manifest.objects.flatMap((o: { collision: { node: string } | null }) => (o.collision ? [o.collision.node] : []));
    expect([...nodes].sort()).toEqual(declared.sort());
    expect(glb.extras).toMatchObject({ units: "metres", upAxis: "Y", fidelity: "exact" });
    // Observed units, scale and provenance for the plate, as readiness states them.
    expect(previs.readiness.files.find((f) => f.path === "previs/world/scan.ply")!.units).toBe("as captured (not rescaled)");
    // Owner decision (#148 option C): readiness names the placement the plate does not carry.
    const unplaced = previs.readiness.assumptions.filter((x) => x.startsWith("World "));
    expect(unplaced).toEqual([flipY
      ? "World Terrace scan is exported unplaced (previs/world/scan.ply): scale \u00d71.7, ground \u22120.42 m, yaw 30\u00b0 and upright flip (180\u00b0 about X) are not applied"
      : "World Terrace scan is exported unplaced (previs/world/scan.ply): scale \u00d71.7, ground \u22120.42 m and yaw 30\u00b0 are not applied"]);
    // The engine package carries no plate, so it says nothing about the world.
    expect(engine.readiness.assumptions.some((x) => x.startsWith("World "))).toBe(false);

    // A live edit after the take cannot reach the frozen handoff.
    scene = await current();
    await setOps([{ type: "set params", id: "scan", params: { ...params, yaw: -75, metricScale: 0.5, flipY: !flipY } }]);
    expect(scene.objects.find((o) => o.id === "scan")!.params).toMatchObject({ yaw: -75, metricScale: 0.5, flipY: !flipY });
    const again = await exportPack("previs", take.id), engineAgain = await exportPack("engine", take.id);
    expect(again.files.get("previs/world/scan.ply")).toEqual(plate);
    // The note is re-planned from the frozen take, not the live edit (yaw −75°, scale 0.5).
    expect(again.readiness.assumptions.filter((x) => x.startsWith("World "))).toEqual(unplaced);
    for (const path of ["engine/manifest.json", "engine/collision.glb"]) expect(text(engineAgain.files.get(path)!), path).toBe(text(engine.files.get(path)!));
    expect((await (await requestAs(user, `/api/exports/${previs.id}/files/previs/world/scan.ply`)).arrayBuffer()).byteLength).toBe(plate.byteLength);
  });
});

describe("world placement note in readiness (#148 option C)", () => {
  const world = (name: string, params: Partial<WorldParams>) => {
    const o = newWorldObject("w", { width: 20, depth: 12, height: 8 }, name, { source: "scan", state: "succeeded", splatKey: "k/splat.spz", splatFormat: "spz", ...params });
    return { scene: { objects: [o] } as unknown as Scene, files: [{ path: "previs/world/w.spz", writer: "world-splat" }] as PlannedFile[] };
  };
  it("names only the values that are not applied", () => {
    const one = world("Scan A", { flipY: false, metricScale: null, groundOffset: null, yaw: 0 });
    expect(worldPlacementWarnings(one.scene, one.files)).toEqual([]);
    const yawOnly = world("Scan B", { flipY: false, yaw: -12.5 });
    expect(worldPlacementWarnings(yawOnly.scene, yawOnly.files)).toEqual(["World Scan B is exported unplaced (previs/world/w.spz): yaw \u221212.5\u00b0 is not applied"]);
    // flipY defaults to on: a y-down plate still needs the upright flip.
    const flipDefault = world("Scan C", {});
    expect(worldPlacementWarnings(flipDefault.scene, flipDefault.files)).toEqual(["World Scan C is exported unplaced (previs/world/w.spz): upright flip (180\u00b0 about X) is not applied"]);
    // No plate planned (another pack, or no stored splat): no note.
    expect(worldPlacementWarnings(flipDefault.scene, [])).toEqual([]);
  });

  it("gives each plate in one package its own line, told apart by path even when the names match", () => {
    const plate = (id: string, params: Partial<WorldParams>) =>
      newWorldObject(id, { width: 20, depth: 12, height: 8 }, "Scan", { source: "scan", state: "succeeded", splatKey: `k/${id}.spz`, splatFormat: "spz", ...params });
    // "w" is a prefix of "w2": each note must still come from its own object.
    const scene = { objects: [plate("w", { flipY: false, metricScale: 2 }), plate("w2", { flipY: false }), plate("w3", { flipY: false, yaw: 90 })] } as unknown as Scene;
    const files = ["w", "w2", "w3"].map((id) => ({ path: `previs/world/${id}.spz`, writer: "world-splat" })) as PlannedFile[];
    expect(worldPlacementWarnings(scene, files)).toEqual([
      "World Scan is exported unplaced (previs/world/w.spz): scale ×2 is not applied",
      "World Scan is exported unplaced (previs/world/w3.spz): yaw 90° is not applied",
    ]);
    // Every line says the values are not applied; none says the media was moved, scaled or rotated.
    for (const line of worldPlacementWarnings(scene, files)) expect(line).toMatch(/ is not applied$| are not applied$/);
  });
});
