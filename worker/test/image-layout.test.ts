import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseLayoutResult, proposeLayout } from "../services/imageLayout";
import { registerAdapter, type ProviderAdapter } from "../services/adapters";
import { overrideProvider } from "../services/providers";
import type { GenerationMessage } from "../queue";
import { layoutResultSchema } from "../../shared/image-layout";
import type { Scene } from "../../shared/scene";
import { layoutFixture } from "./fixtures/layout-result";
import {
  json,
  registerUser,
  request,
  requestAs,
  resetDatabase,
  type TestUser,
} from "./helpers";

/** A GPU-host stand-in behind the #9 adapter interface (Deliverable 2 is blocked). */
const fakeHost: ProviderAdapter = {
  kind: "image_layout",
  provider: "tripo",
  secret: "TRIPO_API_KEY",
  start: async () => ({ taskId: "t", stage: "layout", quality: null }),
  poll: async () => ({ status: "running" }),
};
const sent: GenerationMessage[] = [];
let restore: (() => void)[] = [];
function configure() {
  restore.push(
    registerAdapter(fakeHost),
    overrideProvider("tripo", { termsStatus: "confirmed", checkedOn: "2026-12-04", doc: "Tripo" }),
  );
  (env as { TRIPO_API_KEY?: string }).TRIPO_API_KEY = "fake-key";
}
afterEach(() => {
  restore.forEach((r) => r());
  restore = [];
  vi.restoreAllMocks();
});

const call = (user: TestUser | null, path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  if (user) headers.set("Cookie", user.cookie);
  return request(path, { ...init, headers });
};

/** Finish a job the way the GenerationJob DO would: JSON result in R2, key in output_keys. */
async function finish(jobId: string, result: unknown, scale?: number) {
  const key = `users/${user.id}/layouts/${jobId}.json`;
  await env.BUCKET.put(key, JSON.stringify(result), { httpMetadata: { contentType: "application/json" } });
  await env.DB.prepare(
    "UPDATE generation_jobs SET status='succeeded', output_keys=?, request_json=COALESCE(?, request_json) WHERE id=?",
  )
    .bind(
      JSON.stringify([key]),
      scale === undefined
        ? null
        : JSON.stringify({ kind: "image_layout", request: { assetKey: imageKey, scale } }),
      jobId,
    )
    .run();
}

let user: TestUser, other: TestUser, scene: Scene, imageKey: string;
beforeEach(async () => {
  sent.length = 0;
  await resetDatabase();
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => {
    sent.push(body as GenerationMessage);
    return undefined as never;
  });
  user = await registerUser("layout@example.test");
  other = await registerUser("other-layout@example.test");
  const p = await requestAs(user, "/api/projects", json("POST", {
    title: "Lobby", category: "interior-design", chatType: "concept",
  }));
  const projectId = ((await p.json()) as { id: string }).id;
  const s = await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", {
    title: "Lobby", bounds: { width: 10, depth: 8, height: 4 },
  }));
  scene = (await s.json()) as Scene;
  const up = await requestAs(user, "/api/assets", {
    method: "POST",
    headers: { "Content-Type": "image/png" },
    body: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]),
  });
  imageKey = ((await up.json()) as { key: string }).key;
});

describe("start route", () => {
  const start = (u: TestUser | null, body: unknown, id = scene.id) =>
    call(u, `/api/scenes/${id}/image-layouts`, json("POST", body));
  beforeEach(configure);
  it("refuses without a session", async () => {
    expect((await start(null, { assetKey: imageKey })).status).toBe(401);
  });
  it("returns 404 for another user's scene", async () => {
    expect((await start(other, { assetKey: imageKey })).status).toBe(404);
  });
  it("returns 400 for another user's key or unknown fields", async () => {
    expect((await start(user, { assetKey: `users/${other.id}/x.png` })).status).toBe(400);
    expect((await start(user, { assetKey: imageKey, provenance: "exact" })).status).toBe(400);
  });
  it("returns 503 not configured with no host adapter and writes no job", async () => {
    restore.forEach((r) => r());
    restore = [];
    const res = await start(user, { assetKey: imageKey });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/not configured/);
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>();
    expect(rows?.n).toBe(0);
    expect(sent).toHaveLength(0);
    const est = (await (await call(user, `/api/scenes/${scene.id}/image-layouts/estimate`)).json()) as { configured: boolean; price: unknown };
    expect(est).toMatchObject({ configured: false, price: null });
  });
  it("inserts an image_layout job through the jobs service and returns 202", async () => {
    const res = await start(user, { assetKey: imageKey, scale: 2 });
    expect(res.status).toBe(202);
    const { jobId, costCredits } = (await res.json()) as { jobId: string; costCredits: number | null };
    expect(jobId).toMatch(/^job-/);
    expect(costCredits).toBeNull(); // no price row until Deliverable 2
    const row = await env.DB.prepare("SELECT * FROM generation_jobs WHERE id=?").bind(jobId).first<{
      kind: string; scene_id: string; request_json: string; cost_credits: number | null; status: string;
    }>();
    expect(row).toMatchObject({ kind: "image_layout", scene_id: scene.id, cost_credits: null, status: "queued" });
    expect(JSON.parse(row!.request_json).request).toEqual({ assetKey: imageKey, scale: 2 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "image_layout", jobId, referenceKey: imageKey });
  });
});

describe("proposal and apply", () => {
  beforeEach(configure);
  async function started(result: unknown = layoutFixture) {
    const res = await call(user, `/api/scenes/${scene.id}/image-layouts`, json("POST", { assetKey: imageKey, scale: 2 }));
    const jobId = ((await res.json()) as { jobId: string }).jobId;
    await finish(jobId, result);
    return jobId;
  }
  it("proposes separate objects in metres and writes nothing", async () => {
    const jobId = await started();
    const res = await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}`);
    const body = (await res.json()) as { objects: { size: { width: number }; position: { x: number }; state: string }[] };
    expect(body.objects).toHaveLength(3);
    expect(body.objects[0].size.width).toBe(2);
    expect(body.objects[0].position.x).toBe(-2);
    const snap = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
    expect(snap.revision).toBe(scene.revision);
    expect(snap.objects).toHaveLength(0);
  });
  it("applies checked objects as one logged batch tagged visual only", async () => {
    const jobId = await started();
    const res = await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}/apply`,
      json("POST", { baseRevision: scene.revision, objectIds: ["sofa", "table"] }));
    expect(res.status).toBe(200);
    const next = (await res.json()) as Scene;
    expect(next.revision).toBe(scene.revision + 1);
    expect(next.objects).toHaveLength(2);
    expect(next.objects.every((o) => o.provenance === "visual only")).toBe(true);
    const log = (await (await requestAs(user, `/api/scenes/${scene.id}/ops?since=${scene.revision}`)).json()) as { source: string }[];
    expect(log).toHaveLength(1);
    expect(log[0].source).toBe(`image-layout:${jobId}`);
    // Each created object moves on its own.
    const move = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", {
      baseRevision: scene.revision + 1, ops: [{ type: "move", id: next.objects[0].id, position: { x: -3, y: 0.5, z: 0 } }],
    }));
    expect(move.status).toBe(200);
  });
  it("refuses client geometry or provenance on apply", async () => {
    const jobId = await started();
    const res = await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}/apply`,
      json("POST", { baseRevision: scene.revision, objectIds: ["sofa"], provenance: "exact" }));
    expect(res.status).toBe(400);
  });
  it("says why a layout stopped when it was cancelled from the queue (#159)", async () => {
    const res0 = await call(user, `/api/scenes/${scene.id}/image-layouts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ assetKey: imageKey }) });
    const { jobId } = (await res0.json()) as { jobId: string };
    expect((await call(user, `/api/jobs/${jobId}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: "No longer needed" }) })).status).toBe(200);
    const body = (await (await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}`)).json()) as { status: string; error: string };
    expect(body).toMatchObject({ status: "cancelled", error: "No longer needed", objects: [] });
  });
  it("refuses another user's job and scene", async () => {
    const jobId = await started();
    expect((await call(other, `/api/scenes/${scene.id}/image-layouts/${jobId}`)).status).toBe(404);
  });
  it("reaches a job only through its own scene, also for its owner", async () => {
    const jobId = await started();
    const { projectId } = scene as Scene & { projectId: string };
    const second = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Second" }))).json()) as Scene;
    const at = `/api/scenes/${second.id}/image-layouts/${jobId}`;
    expect((await call(user, at)).status).toBe(404);
    expect((await call(user, `${at}/apply`, json("POST", { baseRevision: second.revision, objectIds: ["sofa"] }))).status).toBe(404);
    const snap = (await (await requestAs(user, `/api/scenes/${second.id}`)).json()) as Scene;
    expect(snap).toMatchObject({ revision: second.revision, objects: [] });
  });
  it("fails a job whose result does not match the schema", async () => {
    const jobId = await started({ objects: [{ id: "x" }] });
    const body = (await (await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}`)).json()) as { status: string; error: string };
    expect(body.status).toBe("failed");
    expect(body.error).toMatch(/schema/);
    const row = await env.DB.prepare("SELECT status, error FROM generation_jobs WHERE id=?").bind(jobId).first<{ status: string; error: string }>();
    expect(row).toMatchObject({ status: "failed" });
    expect(row!.error).toMatch(/schema/);
  });
  it.each(["assetKey", "splatKey"])("does not propose or apply a result whose %s is outside the job's folder", async (field) => {
    const theirs = `users/${other.id}/layouts/their-job/sofa.glb`;
    for (const key of [() => theirs, () => imageKey, (jobId: string) => `users/${user.id}/layouts/${jobId}/../../${other.id}/sofa.glb`]) {
      const jobId = await started();
      const [sofa, ...rest] = layoutFixture.objects;
      await finish(jobId, { ...layoutFixture, objects: [{ ...sofa, [field]: key(jobId) }, ...rest] });
      const apply = await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}/apply`,
        json("POST", { baseRevision: scene.revision, objectIds: ["sofa"] }));
      expect(apply.status).toBe(409);
      const shown = await (await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}`)).json();
      expect(shown).toMatchObject({ status: "failed", error: expect.stringMatching(/outside the job's folder/), objects: [] });
    }
    const snap = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
    expect(snap).toMatchObject({ revision: scene.revision, objects: [] });
  });
  it("refuses an out-of-bounds object on apply and writes nothing", async () => {
    const jobId = await started();
    await finish(jobId, layoutFixture, 10); // sofa now 10 m wide at x=-10: outside a 10 m footprint
    const res = await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}/apply`,
      json("POST", { baseRevision: scene.revision, objectIds: ["sofa"] }));
    expect(res.status).toBe(422);
    const snap = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
    expect(snap.revision).toBe(scene.revision);
  });
});

describe("locks", () => {
  beforeEach(configure);
  it("refuses apply on a structure-locked scene with the typed violation and writes nothing", async () => {
    const lock = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", {
      baseRevision: scene.revision,
      ops: [{ type: "set scene setting", key: "blockout", value: { structureLocked: true, centreLine: 0, settingLine: 0, northAngle: 0 } }],
    }));
    expect(lock.status).toBe(200);
    const res = await call(user, `/api/scenes/${scene.id}/image-layouts`, json("POST", { assetKey: imageKey }));
    const jobId = ((await res.json()) as { jobId: string }).jobId;
    await finish(jobId, layoutFixture);
    const apply = await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}/apply`,
      json("POST", { baseRevision: scene.revision + 1, objectIds: ["sofa"] }));
    expect(apply.status).toBe(422);
    const body = (await apply.json()) as { details: { code: string }[] };
    expect(body.details[0].code).toBe("structure-locked");
    const snap = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
    expect(snap.revision).toBe(scene.revision + 1);
    expect(snap.objects).toHaveLength(0);
  });
});

describe("conversion", () => {
  const base: Scene = {
    id: "s", projectId: "p", title: "t", discipline: "interior", revision: 0, settings: {},
    bounds: { width: 10, depth: 8, height: 4 }, objects: [],
  };
  const result = layoutResultSchema.parse(layoutFixture);
  it("applies the scale", () => {
    const p = proposeLayout(base, "job-1", result, 1);
    expect(p[0].size).toEqual({ width: 1, depth: 0.45, height: 0.5 });
  });
  it("refuses objects outside the bounds", () => {
    const p = proposeLayout(base, "job-1", result, 20);
    expect(p.some((o) => o.state === "refused" && o.violations[0].code === "out-of-bounds")).toBe(true);
  });
  it("flags overlapping objects", () => {
    const overlapping = layoutResultSchema.parse({
      objects: [
        { id: "a", centre: { x: 0, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 }, rotation: { x: 0, y: 0, z: 0 } },
        { id: "b", centre: { x: 0.5, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 }, rotation: { x: 0, y: 0, z: 0 } },
      ],
    });
    const p = proposeLayout(base, "job-1", overlapping);
    expect(p.map((o) => o.state)).toEqual(["flagged", "flagged"]);
    expect(p[0].violations[0].code).toBe("overlap");
  });
  it("rejects a result that does not match the schema", () => {
    expect(parseLayoutResult({ objects: [] }).ok).toBe(false);
    expect(parseLayoutResult({ objects: [{ ...layoutFixture.objects[0], size: { width: -1, depth: 1, height: 1 } }] }).ok).toBe(false);
    expect(parseLayoutResult(layoutFixture).ok).toBe(true);
  });
});
