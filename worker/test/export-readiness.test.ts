/**
 * Package readiness (#140) on the issue's three-object fixture: one
 * dimensioned object, one rotated fixture and one generated mesh that must
 * stay a visual proxy.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { env } from "cloudflare:test";
import { providerGlb } from "./fixtures/provider-assets";
import { resetDatabase, registerUser, requestAs, json, type TestUser } from "./helpers";
import { writeScene } from "../services/scene";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { handleQueueBatch, type QueueBody } from "../queue";
import { packageReadiness, type PackageReadiness } from "../services/export/readiness";

const base = (id: string, over: Partial<SceneObjectInput> = {}): SceneObjectInput => ({
  id,
  parentId: null,
  name: id,
  group: "set",
  role: "platform",
  kind: "box",
  params: {},
  position: { x: 0, y: 0.5, z: 0 },
  size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "draft",
  asset: null,
  material: null,
  notes: null,
  visible: true,
  locked: false,
  ...over,
});
const fixtureParams = {
  type: "profile", mode: "1ch", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "Front",
  positionId: null, offset: 0, focus: { x: 0, y: 0, z: 0 }, beamAngle: 26,
};

let user: TestUser, other: TestUser, scene: Scene, sent: { body: QueueBody }[];
const meshKey = () => `users/${user.id}/models/job-1.glb`;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("readiness@example.test");
  other = await registerUser("readiness-other@example.test");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "Readiness", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Fixture" }))).json()) as Scene;
  const drawn = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", {
    baseRevision: scene.revision,
    ops: [
      { type: "add", object: base("plinth", { name: "Plinth", size: { width: 1.2, height: 0.6, depth: 0.9 }, position: { x: -2, y: 0.3, z: 0 } }) },
      { type: "add", object: base("spot", { name: "Spot", kind: "fixture", group: "lights", role: "fixture", params: fixtureParams, position: { x: 0, y: 5, z: 2 }, rotation: { x: -40, y: 30, z: 0 }, size: { width: 0.3, height: 0.4, depth: 0.3 } }) },
    ],
  }));
  expect(drawn.status).toBe(200);
  await env.BUCKET.put(meshKey(), providerGlb());
  const generated = await writeScene(env, user.id, scene.id,
    { baseRevision: scene.revision + 1, ops: [{ type: "add", object: base("chair", { name: "Chair", group: "props", position: { x: 2, y: 0.5, z: 0 }, asset: meshKey() }) }] },
    "test", "generated asset");
  expect(generated.status).toBe(200);
  scene = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...([...messages] as { body: QueueBody }[]));
    return {} as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

function batch(bodies: QueueBody[]) {
  const messages = bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
  return { queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>;
}
async function exportAndWrite(kind: string, options: object = {}) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind, options }));
  expect(res.status).toBe(202);
  const id = ((await res.json()) as { id: string }).id;
  await handleQueueBatch(batch(sent.map((m) => m.body)), env);
  return id;
}
const readiness = async (id: string, as = user) => requestAs(as, `/api/exports/${id}/readiness`);
type Manifest = { status: string; files: { path: string; fidelity: string; status: string }[] };

describe("package readiness (#140)", () => {
  it("matches the manifest counts and keeps the generated mesh a visual proxy", async () => {
    const id = await exportAndWrite("engine", { target: "godot4" });
    const manifest = (await (await requestAs(user, `/api/exports/${id}`)).json()) as Manifest;
    const r = (await (await readiness(id)).json()) as PackageReadiness;
    expect(manifest.status).toBe("succeeded");
    expect(r.counts).toEqual({
      files: manifest.files.length,
      exact: manifest.files.filter((f) => f.fidelity === "exact").length,
      visualOnly: manifest.files.filter((f) => f.fidelity === "visual_only").length,
      ready: manifest.files.length, expired: 0, failed: 0, cancelled: 0, pending: 0,
    });
    expect(r.files.map((f) => [f.path, f.fidelity])).toEqual(manifest.files.map((f) => [f.path, f.fidelity]));
    // The generated mesh is listed, and only ever as a visual proxy.
    expect(r.files.find((f) => f.path === "models/chair.glb")).toMatchObject({ fidelity: "visual_only", state: "ready", units: "as generated (not rescaled)" });
    expect(r.objects).toMatchObject({ drawn: 3, exact: 2 });
    expect(r.objects.proxies).toEqual([{ id: "chair", name: "Chair", reason: "generated mesh: visual proxy, never exact" }]);
    // A file that draws the chair cannot be exact either.
    expect(r.files.find((f) => f.path === "engine/scene.glb")!.fidelity).toBe("visual_only");
    expect(r.ready).toBe(true);
    expect(r.blockers).toEqual([]);
    expect(r.source).toEqual({ sceneId: scene.id, sceneTitle: "Fixture", revision: scene.revision, take: null });
    expect(r.destination).toMatchObject({ pack: "engine", target: "godot4", options: {} });
    expect(r.destination.formats).toEqual(expect.arrayContaining(["Scene layout (GLB)", "Generated meshes (GLB)", "Engine manifest (JSON)"]));
    expect(r.units).toEqual({ scene: "metres, Y up", display: "metric" });
    expect(r.files.find((f) => f.path === "engine/manifest.json")!.units).toBe("metres, Y up");
  });

  it("stage: states per-file units and the proxy assumption for the generated object", async () => {
    const id = await exportAndWrite("stage");
    const r = (await (await readiness(id)).json()) as PackageReadiness;
    expect(r.status).toBe("succeeded");
    const units = Object.fromEntries(r.files.map((f) => [f.path, f.units]));
    expect(units["stage/rig.mvr"]).toBe("millimetres, Z up");
    expect(units["stage/layout.dxf"]).toBe("metres, Z up");
    expect(units["stage/ground-plan.pdf"]).toBe("metres (scene display units)");
    expect(r.assumptions).toContain("1 generated object is written as nominal bounding boxes marked visual only; no generated mesh is written");
    // The rotated fixture is drawn and exact; the chair is the only proxy.
    expect(r.objects.proxies.map((p) => p.id)).toEqual(["chair"]);
    // The rig MVR states every visible object, so the chair keeps it visual only.
    expect(r.files.find((f) => f.path === "stage/rig.mvr")!.fidelity).toBe("visual_only");
    const manifest = (await (await requestAs(user, `/api/exports/${id}`)).json()) as Manifest;
    expect(r.counts.exact).toBe(manifest.files.filter((f) => f.fidelity === "exact").length);
  });

  it("reports the source take and its revision", async () => {
    const t = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Fixture take" }));
    expect(t.status).toBe(201);
    const take = (await t.json()) as { id: string; number: number };
    const id = await exportAndWrite("bim", { takeId: take.id });
    const r = (await (await readiness(id)).json()) as PackageReadiness;
    expect(r.source.take).toEqual({ id: take.id, number: take.number, name: "Fixture take", revision: scene.revision, available: true });
    expect(r.source.revision).toBe(scene.revision);
    expect(r.destination.options).toEqual({});
    // A deleted take leaves the frozen snapshot as the source, and says so.
    await env.DB.prepare("DELETE FROM takes WHERE id = ?").bind(take.id).run();
    const gone = (await (await readiness(id)).json()) as PackageReadiness;
    expect(gone.source.take).toMatchObject({ id: take.id, available: false, revision: scene.revision });
    expect(gone.blockers).toContain("The source take has been deleted; the frozen snapshot is still the source.");
  });

  it("a failed download is failed, and a written file no longer stored reads expired", async () => {
    // The stored mesh disappears between planning and writing.
    const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "engine", options: { target: "ue5" } }));
    const failedId = ((await res.json()) as { id: string }).id;
    await env.BUCKET.delete(meshKey());
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    const failed = (await (await readiness(failedId)).json()) as PackageReadiness;
    expect(failed.status).toBe("failed");
    expect(failed.ready).toBe(false);
    expect(failed.counts.failed).toBe(1);
    expect(failed.files.find((f) => f.path === "models/chair.glb")).toMatchObject({ state: "failed", fidelity: "visual_only" });
    expect(failed.files.find((f) => f.path === "models/chair.glb")!.detail).toMatch(/stored mesh for Chair is missing/);
    expect(failed.blockers).toContain("1 file failed to write.");

    // A succeeded package whose stored file has gone: the link has expired.
    await env.BUCKET.put(meshKey(), providerGlb());
    sent = [];
    const id = await exportAndWrite("engine", { target: "ue5" });
    await env.BUCKET.delete(`users/${user.id}/exports/${id}/engine/manifest.json`);
    const r = (await (await readiness(id)).json()) as PackageReadiness;
    expect(r.status).toBe("succeeded");
    expect(r.ready).toBe(false);
    expect(r.counts).toMatchObject({ expired: 1, ready: r.counts.files - 1 });
    expect(r.files.find((f) => f.path === "engine/manifest.json")).toMatchObject({ state: "expired" });
    expect(r.blockers).toEqual(["1 written file is no longer stored (link expired)."]);
    // The download itself agrees.
    expect((await requestAs(user, `/api/exports/${id}/files/engine/manifest.json`)).status).toBe(404);
  });

  it("is owner only and writes nothing", async () => {
    const id = await exportAndWrite("stage");
    expect((await readiness(id, other)).status).toBe(404);
    expect((await readiness("exp-nope")).status).toBe(404);
    const before = await env.DB.prepare("SELECT status, updated_at FROM export_packages WHERE id = ?").bind(id).first();
    const listed = (await env.BUCKET.list({ prefix: `users/${user.id}/exports/${id}/` })).objects.length;
    expect((await readiness(id)).status).toBe(200);
    expect(await env.DB.prepare("SELECT status, updated_at FROM export_packages WHERE id = ?").bind(id).first()).toEqual(before);
    expect((await env.BUCKET.list({ prefix: `users/${user.id}/exports/${id}/` })).objects.length).toBe(listed);
  });
});

describe("packageReadiness", () => {
  const pkg = { id: "exp-1", scene_id: "s", kind: "engine", options: {}, status: "succeeded", error: null, created_at: "t" };
  const scene = { id: "s", title: "S", revision: 4, settings: { "lens-arch": { units: "imperial" } }, objects: [] } as unknown as Scene;
  it("never reports a mesh writer exact, even if a row claims it", () => {
    const r = packageReadiness({
      pkg, scene, files: [{ path: "models/a.glb", writer: "models", fidelity: "exact", status: "succeeded", error: null, size_bytes: 1 }],
      stored: new Set(["models/a.glb"]), cancelled: new Set(), assumptions: [],
    });
    expect(r.files[0].fidelity).toBe("visual_only");
    expect(r.counts.exact).toBe(0);
  });
  it("drawings follow the display units; cancelled files are not failures; unknown writers say so", () => {
    const r = packageReadiness({
      pkg: { ...pkg, status: "cancelled" }, scene,
      files: [
        { path: "stage/ground-plan.pdf", writer: "stage-drawings", fidelity: "exact", status: "succeeded", error: null, size_bytes: 1 },
        { path: "x.bin", writer: "new-writer", fidelity: "exact", status: "failed", error: "Cancelled before it was written.", size_bytes: null },
      ],
      stored: new Set(["stage/ground-plan.pdf"]), cancelled: new Set(["x.bin"]), assumptions: [],
    });
    expect(r.files.map((f) => [f.units, f.state])).toEqual([["feet and inches (scene display units)", "ready"], ["not stated by the writer", "cancelled"]]);
    expect(r.counts).toMatchObject({ failed: 0, cancelled: 1 });
    expect(r.blockers).toEqual(["The package was cancelled before every file was written."]);
  });
  it("states units for each experience pack file (#140)", () => {
    const row = (path: string, writer: string) => ({ path, writer, fidelity: "exact", status: "succeeded", error: null, size_bytes: 1 });
    const files = [
      row("experience/plan.json", "experience-plan"),
      row("experience/stand-drawing.pdf", "experience-packs"),
      row("experience/graphics-schedule.csv", "experience-packs"),
      row("experience/visitor-route.csv", "experience-packs"),
      row("experience/power-av-schedule.csv", "experience-power-av"),
    ];
    const units = (s: Scene) => packageReadiness({ pkg, scene: s, files, stored: new Set(files.map((f) => f.path)), cancelled: new Set(), assumptions: [] }).files.map((f) => f.units);
    expect(units(scene)).toEqual([
      "metres, X/Z plan (Y up)",
      "feet and inches (scene display units)",
      "metres and degrees",
      "metres, square metres and seconds",
      "metres and watts",
    ]);
    expect(units({ ...scene, settings: {} })[1]).toBe("metres (scene display units)");
    // An unknown file from the same writer is not given another file's units.
    expect(packageReadiness({ pkg, scene, files: [row("experience/other.csv", "experience-packs")], stored: new Set(), cancelled: new Set(), assumptions: [] }).files[0].units).toBe("not stated by the writer");
  });
});

describe("a scene's earlier packages (#140)", () => {
  type History = { packages: { id: string; kind: string; status: string; options: object; createdAt: string; source: { revision: number; bounds: Scene["bounds"]; units: string; take: { number: number | null; name: string | null; available: boolean } | null }; files: { total: number; written: number; missing: number; missingPaths: string[] } }[]; next: string | null };
  const history = async (query = "") => (await (await requestAs(user, `/api/scenes/${scene.id}/export-history${query}`)).json()) as History;

  it("lists each package with its destination, frozen source, state, date and files no longer stored, newest first", async () => {
    const live = await exportAndWrite("stage");
    const take = (await (await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Opening" }))).json()) as { id: string; number: number };
    const saved = scene.revision;
    const renamed = await requestAs(user, `/api/takes/${take.id}`, json("PATCH", { name: "Later name" }));
    expect(renamed.status).toBe(200);
    sent = [];
    const fromTake = await exportAndWrite("engine", { target: "ue5", takeId: take.id });
    await env.DB.prepare("UPDATE export_packages SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").bind(live).run();
    await env.BUCKET.delete(`users/${user.id}/exports/${fromTake}/engine/manifest.json`);
    const { packages, next } = await history();
    expect(next).toBeNull();
    expect(packages.map((p) => [p.id, p.kind, p.status])).toEqual([[fromTake, "engine", "succeeded"], [live, "stage", "succeeded"]]);
    expect(packages[0]).toMatchObject({
      options: { target: "ue5", takeId: take.id },
      source: { revision: saved, bounds: scene.bounds, units: "metric", take: { number: take.number, name: "Later name", available: true } },
      files: { missing: 1, missingPaths: ["engine/manifest.json"] },
    });
    expect(packages[0].files.written).toBe(packages[0].files.total);
    expect(packages[1]).toMatchObject({ createdAt: "2026-01-01T00:00:00.000Z", source: { revision: saved, take: null }, files: { missing: 0, missingPaths: [] } });
    // The recorded take is stated even after the take is renamed or gone.
    await env.DB.prepare("DELETE FROM takes WHERE id = ?").bind(take.id).run();
    expect((await history()).packages[0].source.take).toMatchObject({ number: take.number, name: "Later name", available: false });
    const one = (await (await requestAs(user, `/api/exports/${fromTake}`)).json()) as { source: object };
    expect(one.source).toEqual((await history()).packages[0].source);
    expect(JSON.stringify(packages)).not.toContain("users/");
  });

  it("pages with ?before, reads only this scene and is owner only", async () => {
    expect((await history()).packages).toEqual([]);
    const first = await exportAndWrite("bim");
    // The same instant for all: the id still gives one order and no row twice.
    for (let i = 0; i < 11; i++)
      await env.DB.prepare(
        "INSERT INTO export_packages (id, user_id, scene_id, kind, options, snapshot, status, r2_prefix, created_at, updated_at) SELECT ?, user_id, scene_id, kind, options, snapshot, 'failed', ?, created_at, updated_at FROM export_packages WHERE id = ?",
      ).bind(`exp_copy_${String(i).padStart(2, "0")}`, `users/${user.id}/exports/exp_copy_${i}/`, first).run();
    const one = await history();
    expect(one.packages).toHaveLength(10);
    expect(one.next).toBe(one.packages[9].id);
    const two = await history(`?before=${one.next}`);
    expect(two.next).toBeNull();
    const ids = [...one.packages, ...two.packages].map((p) => p.id);
    expect(ids).toHaveLength(12);
    expect(new Set(ids).size).toBe(12);
    expect((await history("?before=exp_unknown")).packages).toEqual([]);
    expect((await requestAs(other, `/api/scenes/${scene.id}/export-history`)).status).toBe(404);
  });
});
