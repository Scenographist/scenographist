import { env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { overrideProvider } from "../services/providers";
import { handleGenerationBatch, type GenerationMessage } from "../queue";
import { hostOutputSchema, hostToLayout } from "../services/sam3d";
import { hostAccess, signHostGrant, verifyHostGrant, HOST_URL_TTL_MS } from "../lib/hostUrls";
import { hostFixture } from "./fixtures/sam3d-host-output";
import type { Scene } from "../../shared/scene";

let user: TestUser, other: TestUser, scene: Scene, imageKey: string, sent: GenerationMessage[];
let runpod: { path: string; body: unknown; auth: string | null }[];
let status: Record<string, unknown>;
let runStatus = 200;
const restore: (() => void)[] = [];
const ENDPOINT = "https://api.runpod.test/v2/ep-1";
const vars = ["SAM3D_ENDPOINT", "SAM3D_API_KEY", "PUBLIC_ORIGIN"] as const;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("sam3d@example.test");
  other = await registerUser("sam3d-other@example.test");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "Café", category: "interior-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  const s = await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Café", bounds: { width: 10, depth: 8, height: 4 } }));
  scene = (await s.json()) as Scene;
  const up = await requestAs(user, "/api/assets", { method: "POST", headers: { "Content-Type": "image/png" }, body: new Uint8Array([137, 80, 78, 71, 9, 9]) });
  imageKey = ((await up.json()) as { key: string }).key;
  sent = [];
  runpod = [];
  runStatus = 200;
  status = { id: "rp-1", status: "COMPLETED", output: hostFixture };
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => {
    sent.push(body as GenerationMessage);
    return undefined as never;
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(ENDPOINT)) throw new Error(`Unexpected fetch ${url}`);
    const path = url.slice(ENDPOINT.length);
    runpod.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null, auth: new Headers(init?.headers).get("Authorization") });
    if (path === "/run") return Response.json({ id: "rp-1", status: "IN_QUEUE" }, { status: runStatus });
    if (path.startsWith("/cancel/")) return Response.json({ id: "rp-1", status: "CANCELLED" });
    return Response.json(status);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  while (restore.length) restore.pop()!();
  for (const v of vars) delete (env as unknown as Record<string, string>)[v];
});

function configure({ confirm = true } = {}) {
  Object.assign(env, { SAM3D_ENDPOINT: ENDPOINT, SAM3D_API_KEY: "rp-key", PUBLIC_ORIGIN: "https://example.com" });
  if (confirm) restore.push(overrideProvider("sam3d", { termsStatus: "confirmed", checkedOn: "2026-12-07", doc: "SAM 3D Objects" }));
}
const start = (as = user) => requestAs(as, `/api/scenes/${scene.id}/image-layouts`, json("POST", { assetKey: imageKey }));
async function run(message: GenerationMessage) {
  const calls = { retried: 0 };
  await handleGenerationBatch(
    {
      queue: "test",
      messages: [{ id: message.jobId, timestamp: new Date(), body: message, attempts: 1, ack() {}, retry() { calls.retried++; } }],
      ackAll() {},
      retryAll() {},
    } as unknown as MessageBatch<GenerationMessage>,
    env,
  );
  return calls;
}
const poll = (jobId: string) => runDurableObjectAlarm(env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(jobId)));
const row = (id: string) => env.DB.prepare("SELECT * FROM generation_jobs WHERE id = ?").bind(id).first<Record<string, unknown>>();
/** Upload a file the way the GPU host does: PUT to the signed URL plus a name. */
const upload = (uploadUrl: string, name: string, bytes = new Uint8Array([103, 108, 84, 70, 2, 0, 0, 0])) =>
  request(new URL(`${uploadUrl}/${name}`).pathname, { method: "PUT", body: bytes, headers: { "Content-Length": String(bytes.length) } });

describe("host poses to layout", () => {
  it("turns camera-space poses into a floor-standing, centred layout with mesh keys", () => {
    const layout = hostToLayout(hostOutputSchema.parse(hostFixture), "users/u/layouts/job-1/");
    const [chair, table] = layout.objects;
    expect(chair).toMatchObject({
      id: "chair-1",
      label: "Chair",
      size: { width: 0.5, height: 0.9, depth: 0.5 },
      rotation: { x: 0, y: 0, z: 0 },
      assetKey: "users/u/layouts/job-1/chair-1.glb",
      splatKey: "users/u/layouts/job-1/chair-1.ply",
    });
    // Both bases rest on the floor (camera y +1.2 m → scene y 0).
    expect(chair.centre.y).toBeCloseTo(0.45, 3);
    expect(table.centre.y).toBeCloseTo(0.375, 3);
    // The camera looks along -z: the farther table has the smaller z.
    expect(table.centre.z).toBeLessThan(chair.centre.z);
    expect(chair.centre.x).toBeGreaterThan(table.centre.x);
    // A quarter turn about the camera's y axis stays a quarter turn about y.
    expect(Math.abs(table.rotation.y)).toBeCloseTo(90, 1);
    expect(layout.scale).toBe(1);
  });

  it("rejects output outside the contract", () => {
    expect(hostOutputSchema.safeParse({ ...hostFixture, version: 2 }).success).toBe(false);
    expect(hostOutputSchema.safeParse({ ...hostFixture, objects: [{ ...hostFixture.objects[0], glb: "../x.glb" }] }).success).toBe(false);
    expect(hostOutputSchema.safeParse({ ...hostFixture, objects: [{ ...hostFixture.objects[0], extent: [0, 1, 1] }] }).success).toBe(false);
    expect(hostOutputSchema.safeParse({ ...hostFixture, objects: [] }).success).toBe(false);
  });
});

describe("signed host file URLs", () => {
  it("verifies its own tokens and refuses forged, altered or expired ones", async () => {
    const token = await signHostGrant("s", { m: "GET", k: "users/a/x.png", e: Date.now() + 1000 });
    expect(await verifyHostGrant("s", token)).toMatchObject({ m: "GET", k: "users/a/x.png" });
    expect(await verifyHostGrant("other", token)).toBeNull();
    const [payload, sig] = token.split(".");
    const forged = btoa(JSON.stringify({ m: "GET", k: "users/b/x.png", e: Date.now() + 1000 })).replace(/=+$/, "");
    expect(await verifyHostGrant("s", `${forged}.${sig}`)).toBeNull();
    expect(await verifyHostGrant("s", `${payload}.${sig}.x`)).toBeNull();
    expect(await verifyHostGrant("s", token, Date.now() + 2000)).toBeNull();
  });

  it("serves the one granted file without a session and refuses the wrong method or a bad token", async () => {
    const access = await hostAccess(env.SESSION_SECRET, "https://example.com", { imageKey, uploadPrefix: `users/${user.id}/layouts/job-x/` });
    expect(Date.parse(access.expiresAt) - Date.now()).toBeLessThanOrEqual(HOST_URL_TTL_MS);
    const got = await request(new URL(access.imageUrl).pathname);
    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71, 9, 9]));
    // The upload token cannot read, the read token cannot upload.
    expect((await request(new URL(access.uploadUrl).pathname)).status).toBe(403);
    expect((await upload(access.imageUrl, "a.glb")).status).toBe(403);
    expect((await request("/api/host-files/not.atoken")).status).toBe(403);
    // A session cookie is not a substitute for the token.
    expect((await requestAs(user, "/api/host-files/x.y")).status).toBe(403);
  });

  it("stores uploads under the granted folder only, with a length, a safe name and no overwrite", async () => {
    const prefix = `users/${user.id}/layouts/job-x/`;
    const { uploadUrl } = await hostAccess(env.SESSION_SECRET, "https://example.com", { imageKey, uploadPrefix: prefix });
    const ok = await upload(uploadUrl, "chair-1.glb");
    expect(ok.status).toBe(201);
    expect(await env.BUCKET.head(`${prefix}chair-1.glb`)).not.toBeNull();
    expect((await upload(uploadUrl, "chair-1.glb")).status).toBe(409);
    expect((await upload(uploadUrl, "chair.exe")).status).toBe(400);
    expect((await upload(uploadUrl, "..%2Fx.glb")).status).toBe(400);
    const path = new URL(`${uploadUrl}/big.glb`).pathname;
    expect((await request(path, { method: "PUT", body: "x", headers: { "Content-Length": String(200 * 1024 * 1024) } })).status).toBe(413);
  });
});

describe("image to layout on SAM 3D", () => {
  it("is not configured without the endpoint, key and origin, and writes nothing", async () => {
    const res = await start();
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/not configured/);
    Object.assign(env, { SAM3D_ENDPOINT: ENDPOINT, SAM3D_API_KEY: "rp-key" });
    expect((await start()).status).toBe(503); // PUBLIC_ORIGIN missing
    expect(sent).toHaveLength(0);
    expect(runpod).toHaveLength(0);
  });

  it("refuses while the sam3d register row is unconfirmed, even when configured", async () => {
    configure({ confirm: false });
    const res = await start();
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/not cleared/);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>())!.n).toBe(0);
  });

  it("shows the price first, runs the host, stores its meshes and applies them as visual-only drafts", async () => {
    configure();
    const est = (await (await requestAs(user, `/api/scenes/${scene.id}/image-layouts/estimate`)).json()) as Record<string, unknown>;
    expect(est).toMatchObject({ configured: true, provider: "sam3d", price: { credits: 16, minutes: 5 } });
    const res = await start();
    expect(res.status).toBe(202);
    const { jobId, costCredits } = (await res.json()) as { jobId: string; costCredits: number };
    expect(costCredits).toBe(16);
    expect(await row(jobId)).toMatchObject({ provider: "sam3d", cost_credits: 16, quality: "draft" });

    await run(sent[0]);
    const runCall = runpod[0] as { path: string; body: { input: Record<string, string | number> }; auth: string };
    expect(runCall.path).toBe("/run");
    expect(runCall.auth).toBe("Bearer rp-key");
    expect(runCall.body.input).toMatchObject({ contract: 1, max_objects: 12 });
    expect(JSON.stringify(runCall.body)).not.toContain("rp-key");
    // The host reads the image and uploads its meshes through the signed URLs.
    expect((await request(new URL(String(runCall.body.input.image_url)).pathname)).status).toBe(200);
    const uploadUrl = String(runCall.body.input.upload_url);
    for (const name of ["chair-1.glb", "chair-1.ply", "table-1.glb"]) expect((await upload(uploadUrl, name)).status).toBe(201);

    await poll(jobId);
    const done = await row(jobId);
    expect(done).toMatchObject({ status: "succeeded", r2_key: `users/${user.id}/layouts/${jobId}/layout.json` });
    expect(JSON.parse(String(done!.output_keys))).toEqual([
      `users/${user.id}/layouts/${jobId}/layout.json`,
      `users/${user.id}/layouts/${jobId}/chair-1.glb`,
      `users/${user.id}/layouts/${jobId}/chair-1.ply`,
      `users/${user.id}/layouts/${jobId}/table-1.glb`,
    ]);

    const proposal = (await (await requestAs(user, `/api/scenes/${scene.id}/image-layouts/${jobId}`)).json()) as {
      revision: number;
      objects: { sourceId: string; objectId: string; asset: string | null; state: string }[];
    };
    expect(proposal.objects.map((o) => [o.sourceId, o.asset])).toEqual([
      ["chair-1", `users/${user.id}/layouts/${jobId}/chair-1.glb`],
      ["table-1", `users/${user.id}/layouts/${jobId}/table-1.glb`],
    ]);
    const apply = await requestAs(
      user,
      `/api/scenes/${scene.id}/image-layouts/${jobId}/apply`,
      json("POST", { baseRevision: proposal.revision, objectIds: ["chair-1", "table-1"] }),
    );
    expect(apply.status).toBe(200);
    const after = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
    const chair = after.objects.find((o) => o.id === proposal.objects[0].objectId)!;
    expect(chair).toMatchObject({ asset: `users/${user.id}/layouts/${jobId}/chair-1.glb`, status: "draft", provenance: "visual only" });
  });

  it("fails the job when the host output breaks the contract or names a file it never uploaded", async () => {
    configure();
    status = { id: "rp-1", status: "COMPLETED", output: { ...hostFixture, frame: "opengl" } };
    let { jobId } = (await (await start()).json()) as { jobId: string };
    await run(sent[0]);
    await poll(jobId);
    expect(await row(jobId)).toMatchObject({ status: "failed" });
    expect(String((await row(jobId))!.error)).toMatch(/contract/);

    status = { id: "rp-1", status: "COMPLETED", output: hostFixture };
    ({ jobId } = (await (await start()).json()) as { jobId: string });
    await run(sent[1]);
    await poll(jobId); // nothing was uploaded
    expect(await row(jobId)).toMatchObject({ status: "failed" });
  });

  it("fails on a host failure and retries a busy host from the queue", async () => {
    configure();
    status = { id: "rp-1", status: "FAILED", error: "CUDA out of memory" };
    const { jobId } = (await (await start()).json()) as { jobId: string };
    await run(sent[0]);
    await poll(jobId);
    expect(await row(jobId)).toMatchObject({ status: "failed", error: "SAM 3D host job failed: CUDA out of memory" });

    runStatus = 503;
    await start();
    const calls = await run(sent[1]);
    expect(calls.retried).toBe(1);
  });

  it("cancels: the row fails, the host job is cancelled and nothing is proposed", async () => {
    configure();
    status = { id: "rp-1", status: "IN_PROGRESS" };
    const { jobId } = (await (await start()).json()) as { jobId: string };
    await run(sent[0]);
    expect((await requestAs(other, `/api/scenes/${scene.id}/image-layouts/${jobId}/cancel`, { method: "POST" })).status).toBe(404);
    const res = await requestAs(user, `/api/scenes/${scene.id}/image-layouts/${jobId}/cancel`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(runpod.at(-1)!.path).toBe("/cancel/rp-1");
    expect(await row(jobId)).toMatchObject({ status: "failed", error: "Cancelled" });
    status = { id: "rp-1", status: "COMPLETED", output: hostFixture };
    await poll(jobId);
    expect(await row(jobId)).toMatchObject({ status: "failed" });
    expect((await requestAs(user, `/api/scenes/${scene.id}/image-layouts/${jobId}/cancel`, { method: "POST" })).status).toBe(409);
  });
});
