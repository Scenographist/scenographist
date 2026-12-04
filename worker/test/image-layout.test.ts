import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import type { AppEnv } from "../env";
import { requireAuth } from "../middleware/auth";
import { onError } from "../lib/errors";
import {
  createImageLayoutRoutes,
  type LayoutJobStore,
} from "../routes/imageLayout";
import {
  parseLayoutResult,
  proposeLayout,
  type LayoutJob,
} from "../services/imageLayout";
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

const jobs = new Map<string, LayoutJob>();
const fixtureStore: LayoutJobStore = {
  configured: () => true,
  start: async (_env, input) => {
    const id = `job-${crypto.randomUUID().slice(0, 8)}`;
    jobs.set(id, {
      id,
      userId: input.userId,
      sceneId: input.sceneId,
      status: "succeeded",
      error: null,
      result: layoutFixture,
      scale: input.scale,
    });
    return { jobId: id };
  },
  get: async (_env, _userId, jobId) => jobs.get(jobId) ?? null,
  fail: async (_env, jobId, error) => {
    const j = jobs.get(jobId);
    if (j) Object.assign(j, { status: "failed", error });
  },
};
function appWith(store?: LayoutJobStore) {
  const app = new Hono<AppEnv>();
  app.use("/api/*", requireAuth);
  app.route("/", createImageLayoutRoutes(store));
  app.onError(onError);
  return app;
}
const configured = appWith(fixtureStore);
const call = (user: TestUser | null, path: string, init: RequestInit = {}, app = configured) => {
  const headers = new Headers(init.headers);
  if (user) headers.set("Cookie", user.cookie);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
};

let user: TestUser, other: TestUser, scene: Scene, imageKey: string;
beforeEach(async () => {
  jobs.clear();
  await resetDatabase();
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
    body: new Uint8Array([137, 80, 78, 71, 1, 2, 3]),
  });
  imageKey = ((await up.json()) as { key: string }).key;
});

describe("start route", () => {
  const start = (u: TestUser | null, body: unknown, app = configured, id = scene.id) =>
    call(u, `/api/scenes/${id}/image-layouts`, json("POST", body), app);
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
  it("returns 503 not configured on the mounted app", async () => {
    const res = await request(`/api/scenes/${scene.id}/image-layouts`, {
      ...json("POST", { assetKey: imageKey }),
      headers: { "Content-Type": "application/json", Cookie: user.cookie },
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/not configured/);
  });
  it("returns 202 with a job id when an adapter is registered", async () => {
    const res = await start(user, { assetKey: imageKey });
    expect(res.status).toBe(202);
    expect(((await res.json()) as { jobId: string }).jobId).toMatch(/^job-/);
  });
});

describe("proposal and apply", () => {
  async function started() {
    const res = await call(user, `/api/scenes/${scene.id}/image-layouts`, json("POST", { assetKey: imageKey }));
    return ((await res.json()) as { jobId: string }).jobId;
  }
  it("proposes separate objects in metres and writes nothing", async () => {
    const jobId = await started();
    const res = await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}`);
    const body = (await res.json()) as { objects: { size: { width: number }; position: { x: number }; state: string }[] };
    expect(body.objects).toHaveLength(3);
    expect(body.objects[0].size.width).toBe(2);
    expect(body.objects[0].position.x).toBe(-2);
    const snap = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
    expect(snap.revision).toBe(0);
    expect(snap.objects).toHaveLength(0);
  });
  it("applies checked objects as one logged batch tagged visual only", async () => {
    const jobId = await started();
    const res = await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}/apply`,
      json("POST", { baseRevision: 0, objectIds: ["sofa", "table"] }));
    expect(res.status).toBe(200);
    const next = (await res.json()) as Scene;
    expect(next.revision).toBe(1);
    expect(next.objects).toHaveLength(2);
    expect(next.objects.every((o) => o.provenance === "visual only")).toBe(true);
    const log = (await (await requestAs(user, `/api/scenes/${scene.id}/ops?since=0`)).json()) as { source: string }[];
    expect(log).toHaveLength(1);
    expect(log[0].source).toBe(`image-layout:${jobId}`);
    // Each created object moves on its own.
    const move = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", {
      baseRevision: 1, ops: [{ type: "move", id: next.objects[0].id, position: { x: -3, y: 0.5, z: 0 } }],
    }));
    expect(move.status).toBe(200);
  });
  it("refuses client geometry or provenance on apply", async () => {
    const jobId = await started();
    const res = await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}/apply`,
      json("POST", { baseRevision: 0, objectIds: ["sofa"], provenance: "exact" }));
    expect(res.status).toBe(400);
  });
  it("refuses another user's job and scene", async () => {
    const jobId = await started();
    expect((await call(other, `/api/scenes/${scene.id}/image-layouts/${jobId}`)).status).toBe(404);
  });
  it("fails a job whose result does not match the schema", async () => {
    const jobId = await started();
    jobs.get(jobId)!.result = { objects: [{ id: "x" }] };
    const body = (await (await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}`)).json()) as { status: string; error: string };
    expect(body.status).toBe("failed");
    expect(body.error).toMatch(/schema/);
    expect(jobs.get(jobId)!.status).toBe("failed");
  });
  it("refuses an out-of-bounds object on apply and writes nothing", async () => {
    const jobId = await started();
    jobs.get(jobId)!.scale = 10; // sofa now 10 m wide at x=-10: outside a 10 m footprint
    const res = await call(user, `/api/scenes/${scene.id}/image-layouts/${jobId}/apply`,
      json("POST", { baseRevision: 0, objectIds: ["sofa"] }));
    expect(res.status).toBe(422);
    const snap = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
    expect(snap.revision).toBe(0);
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
