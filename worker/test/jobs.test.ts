import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { requestAs, resetDatabase, json, type TestUser } from "./helpers";
import { input, ops, sceneFor } from "./lens-helpers";
import { ensureDressColumns, insertJobRow } from "./fixtures/dress-columns";
import { createApp } from "../index";
import { duration } from "../routes/jobs";
import type { JobDetail, JobTree, JobSceneGroup } from "../../shared/schema";

// Stand-in for #9's retryJob with the contract that issue defines: a new row
// from the stored request, superseded_by on the old row, one queue message.
const sent: string[] = [];
const app = createApp(undefined, {
  retry: async (e, userId, jobId) => {
    const id = `retry-${jobId}`;
    const old = await e.DB.prepare("SELECT * FROM generation_jobs WHERE id=? AND user_id=?").bind(jobId, userId).first<{ scene_id: string; object_id: string; kind: string }>();
    await insertJobRow({ id, userId, sceneId: old!.scene_id, objectId: old!.object_id, kind: old!.kind, status: "queued" });
    await e.DB.prepare("UPDATE generation_jobs SET superseded_by=? WHERE id=?").bind(id, jobId).run();
    sent.push(id);
    return { id };
  },
  estimate: async () => 3,
});
const call = (user: TestUser, path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  headers.set("Cookie", user.cookie);
  headers.set("cf-connecting-ip", `198.51.100.${Math.floor(Math.random() * 250)}-${crypto.randomUUID()}`);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
};

let a: Awaited<ReturnType<typeof sceneFor>>, b: Awaited<ReturnType<typeof sceneFor>>;
beforeEach(async () => {
  await resetDatabase();
  await ensureDressColumns();
  sent.length = 0;
  a = await sceneFor("jobs-a@example.test", "stage");
  b = await sceneFor("jobs-b@example.test", "stage");
  await ops(a.user, a.scene, [
    { type: "add", object: input("chair", { name: "Chair" }) },
    { type: "add", object: input("table", { name: "Table", position: { x: 3, y: 0.5, z: 0 } }) },
    { type: "add", object: input("lamp", { name: "Lamp", position: { x: -3, y: 0.5, z: 0 } }) },
  ]);
  const t = (m: number) => new Date(Date.UTC(2026, 11, 4, 12, m)).toISOString();
  await insertJobRow({ id: "j-chair-1", userId: a.user.id, sceneId: a.scene.id, objectId: "chair", status: "failed", error: "Provider rejected the prompt", cost: 2, createdAt: t(0), startedAt: t(0), finishedAt: t(1) });
  await insertJobRow({ id: "j-chair-2", userId: a.user.id, sceneId: a.scene.id, objectId: "chair", status: "succeeded", cost: 2, createdAt: t(2), startedAt: t(2), finishedAt: t(5), request: { prompt: "oak chair", quality: "draft" }, outputs: [`users/${a.user.id}/models/j-chair-2.glb`, `users/${a.user.id}/models/j-chair-2.fbx`], triangles: 12000 });
  await env.DB.prepare("UPDATE generation_jobs SET superseded_by='j-chair-2' WHERE id='j-chair-1'").run();
  await insertJobRow({ id: "j-table", userId: a.user.id, sceneId: a.scene.id, objectId: "table", status: "failed", error: "Timed out", cost: 2, createdAt: t(3), startedAt: t(3), finishedAt: t(4) });
  await insertJobRow({ id: "j-lamp", userId: a.user.id, sceneId: a.scene.id, objectId: "lamp", status: "succeeded", provider: "other", cost: 5, quality: "final", createdAt: t(4), startedAt: t(4), finishedAt: t(6) });
  await insertJobRow({ id: "j-world", userId: a.user.id, sceneId: a.scene.id, kind: "world", status: "succeeded", provider: "worlds", createdAt: t(5) });
  await insertJobRow({ id: "j-b", userId: b.user.id, sceneId: b.scene.id, objectId: "x", status: "failed" });
});

describe("job tree", () => {
  it("groups by scene, scoped to the caller, counting objects not jobs", async () => {
    const tree = (await (await call(a.user, "/api/jobs/tree")).json()) as JobTree;
    expect(tree.available).toBe(true);
    expect(tree.scenes).toHaveLength(1);
    const group = tree.scenes[0];
    expect(group.sceneId).toBe(a.scene.id);
    expect(group.jobs).toHaveLength(5);
    expect(group.summary).toMatchObject({ objectsDone: 2, objectsTotal: 3, credits: 11 });
    expect(group.summary.elapsedMs).toBe(6 * 60000);
    const failed = group.jobs.find((j) => j.id === "j-table")!;
    expect(failed).toMatchObject({ status: "failed", error: "Timed out", retryCost: 3, objectName: "Table", durationMs: 60000 });
    const superseded = group.jobs.find((j) => j.id === "j-chair-1")!;
    expect(superseded).toMatchObject({ superseded: true, supersededBy: "j-chair-2" });
    expect(group.jobs.find((j) => j.id === "j-chair-2")!.triangleCount).toBe(12000);
    expect(failed.triangleCount).toBeNull();
    expect(tree.active).toBe(false);
    const other = (await (await call(b.user, "/api/jobs/tree")).json()) as JobTree;
    expect(other.scenes.flatMap((s) => s.jobs.map((j) => j.id))).toEqual(["j-b"]);
  });
  it("marks a finished model as comparable only while its object is in the scene with another one", async () => {
    const model = `users/${a.user.id}/models/done.glb`, late = { userId: a.user.id, sceneId: a.scene.id, r2Key: model };
    await insertJobRow({ ...late, id: "j-done", objectId: "table" });
    await insertJobRow({ ...late, id: "j-gone", objectId: "removed" });
    await insertJobRow({ ...late, id: "j-replaced", objectId: "table", supersededBy: "j-done" });
    await insertJobRow({ ...late, id: "j-split", objectId: "table", kind: "segmentation" });
    await insertJobRow({ ...late, id: "j-failed", objectId: "table", status: "failed" });
    const comparable = async () => ((await (await call(a.user, "/api/generate/jobs")).json()) as { id: string; comparable?: boolean }[]).filter((j) => j.comparable).map((j) => j.id);
    expect(await comparable()).toEqual(["j-done"]);
    await env.DB.prepare("UPDATE scenes SET graph = replace(graph, '\"asset\":null', ?) WHERE id = ?").bind(`"asset":"${model}"`, a.scene.id).run();
    expect(await comparable()).toEqual([]);
    // Also in more scenes than one page of the tree holds.
    const graph = JSON.stringify({ objects: [{ id: "table", asset: null }] }), many = Array.from({ length: 21 }, (_, i) => `many-${i}`);
    for (const id of many) {
      await env.DB.prepare("INSERT INTO scenes (id, user_id, project_id, title, discipline, bounds, graph, revision, created_at, updated_at) SELECT ?, user_id, project_id, title, discipline, bounds, ?, 0, created_at, updated_at FROM scenes WHERE id = ?").bind(id, graph, a.scene.id).run();
      await insertJobRow({ ...late, id, sceneId: id, objectId: "table" });
    }
    expect((await comparable()).sort()).toEqual([...many].sort());
  });
  it("filters by status, provider and kind, and pages by scene", async () => {
    const get = async (q: string) => ((await (await call(a.user, `/api/jobs/tree?${q}`)).json()) as JobTree).scenes.flatMap((s) => s.jobs.map((j) => j.id));
    expect((await get("status=failed")).sort()).toEqual(["j-chair-1", "j-table"]);
    expect(await get("provider=other")).toEqual(["j-lamp"]);
    expect(await get("kind=world")).toEqual(["j-world"]);
    expect(await get(`scene=${b.scene.id}`)).toEqual([]);
    const second = await requestAs(a.user, `/api/projects/${a.projectId}/scenes`, json("POST", { title: "Second" }));
    const secondId = ((await second.json()) as { id: string }).id;
    await insertJobRow({ id: "j-second", userId: a.user.id, sceneId: secondId, objectId: "o", createdAt: new Date(Date.UTC(2026, 11, 5)).toISOString() });
    const page1 = (await (await call(a.user, "/api/jobs/tree?limit=1")).json()) as JobTree;
    expect(page1.scenes.map((s) => s.sceneId)).toEqual([secondId]);
    expect(page1.nextCursor).toBe("1");
    const page2 = (await (await call(a.user, "/api/jobs/tree?limit=1&cursor=1")).json()) as JobTree;
    expect(page2.scenes.map((s) => s.sceneId)).toEqual([a.scene.id]);
    expect(page2.nextCursor).toBeNull();
    expect((await call(a.user, "/api/jobs/tree?status=lost")).status).toBe(400);
  });
  it("per-scene jobs return 404 for another user's scene", async () => {
    const group = (await (await call(a.user, `/api/scenes/${a.scene.id}/jobs`)).json()) as JobSceneGroup;
    expect(group.jobs).toHaveLength(5);
    expect((await call(b.user, `/api/scenes/${a.scene.id}/jobs`)).status).toBe(404);
  });
  it("duration is finish minus start, or time since start while running", () => {
    expect(duration({ status: "succeeded", started_at: "2026-12-04T12:00:00Z", finished_at: "2026-12-04T12:01:30Z" })).toBe(90000);
    expect(duration({ status: "running", started_at: "2026-12-04T12:00:00Z", finished_at: null }, Date.parse("2026-12-04T12:00:10Z"))).toBe(10000);
    expect(duration({ status: "queued", started_at: null, finished_at: null })).toBeNull();
  });
});

describe("retry failed", () => {
  it("retries each failed, non-superseded child once and nothing else", async () => {
    const res = await call(a.user, `/api/scenes/${a.scene.id}/jobs/retry-failed`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ retried: ["j-table"], jobs: ["retry-j-table"], skipped: [] });
    expect(sent).toEqual(["retry-j-table"]);
    const rows = await env.DB.prepare("SELECT id, superseded_by FROM generation_jobs WHERE user_id=? ORDER BY id").bind(a.user.id).all<{ id: string; superseded_by: string | null }>();
    expect(Object.fromEntries(rows.results.map((r) => [r.id, r.superseded_by]))).toEqual({
      "j-chair-1": "j-chair-2",
      "j-chair-2": null,
      "j-lamp": null,
      "j-table": "retry-j-table",
      "j-world": null,
      "retry-j-table": null,
    });
    const tree = (await (await call(a.user, "/api/jobs/tree")).json()) as JobTree;
    expect(tree.scenes[0].summary.objectsTotal).toBe(3);
    expect(tree.active).toBe(true);
  });
  it("another user's scene returns 404, and without a retry service the route answers 503", async () => {
    expect((await call(b.user, `/api/scenes/${a.scene.id}/jobs/retry-failed`, { method: "POST" })).status).toBe(404);
    const bare = createApp();
    const headers = new Headers({ Cookie: a.user.cookie, "cf-connecting-ip": `203.0.113.${Math.floor(Math.random() * 250)}` });
    const res = await bare.fetch(new Request(`https://example.com/api/scenes/${a.scene.id}/jobs/retry-failed`, { method: "POST", headers }), env);
    expect(res.status).toBe(503);
  });
  it("with #9's real retryJob, a job it refuses is skipped and reported, not fatal", async () => {
    // The fixture's failed job has no stored request, so retryJob answers 409.
    const res = await requestAs(a.user, `/api/scenes/${a.scene.id}/jobs/retry-failed`, { method: "POST" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { retried: string[]; skipped: { id: string; reason: string }[] };
    expect(body.retried).toEqual([]);
    expect(body.skipped).toEqual([{ id: "j-table", reason: "Job cannot be retried" }]);
  });
});

describe("job detail and flat list", () => {
  it("returns request JSON, a time-ordered timeline and owned outputs only to the owner", async () => {
    const res = await call(a.user, "/api/generate/jobs/j-chair-2/detail");
    expect(res.status).toBe(200);
    const d = (await res.json()) as JobDetail;
    expect(d.request).toEqual({ prompt: "oak chair", quality: "draft" });
    expect(d.timeline.map((t) => t.label)).toEqual(["Created", "Started", "Finished"]);
    expect(d.outputs.map((o) => o.url)).toEqual([
      `/api/assets/users/${a.user.id}/models/j-chair-2.glb`,
      `/api/assets/users/${a.user.id}/models/j-chair-2.fbx`,
    ]);
    expect(d.outputs.every((o) => o.provenance === "visual only")).toBe(true);
    expect(d.triangles).toBe(12000);
    expect(d.boundingBox).toBeNull();
    expect((await call(b.user, "/api/generate/jobs/j-chair-2/detail")).status).toBe(404);
  });
  it("the flat list carries scene id and title", async () => {
    const rows = (await (await requestAs(a.user, "/api/generate/jobs")).json()) as { id: string; sceneId: string; sceneTitle: string }[];
    expect(rows.find((r) => r.id === "j-table")).toMatchObject({ sceneId: a.scene.id, sceneTitle: "Lens scene" });
    expect(rows.some((r) => r.id === "j-b")).toBe(false);
  });
});

describe("production job services", () => {
  it("prices a retry from the job's kind, provider and quality, and leaves prompt jobs unpriced", async () => {
    const { jobServices } = await import("../index");
    const { priceFor } = await import("../services/pricing");
    const row = { kind: "object", provider: "meshy", quality: "draft" } as Parameters<NonNullable<typeof jobServices.estimate>>[1];
    expect(await jobServices.estimate!(env, row)).toBe(priceFor("object", "meshy", "draft").credits);
    expect(await jobServices.estimate!(env, { ...row, kind: "prompt", quality: null })).toBeNull();
    expect(await jobServices.estimate!(env, { ...row, provider: "nobody" })).toBeNull();
    expect(jobServices.retry).toBeTypeOf("function");
  });
});
