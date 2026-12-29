import { revokeProjectFile } from "../services/file-scan";
import { env, runDurableObjectAlarm } from "cloudflare:test";
import { drawingDocument, withDrawing } from "../../shared/drawing/document";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  json,
  registerUser,
  request,
  requestAs,
  resetDatabase,
  type TestUser,
} from "./helpers";
import { overrideProvider } from "../services/providers";
import {
  handleGenerationBatch,
  startJob,
  type GenerationMessage,
} from "../queue";
import { hostOutputSchema, hostToLayout, sam3dLayout } from "../services/sam3d";
import {
  hostAccess,
  signHostGrant,
  verifyHostGrant,
  HOST_URL_TTL_MS,
} from "../lib/hostUrls";
import { hostFixture } from "./fixtures/sam3d-host-output";
import { proposeLayout } from "../services/imageLayout";
import { priceTable } from "../services/pricing";
import {adapterProblem} from "../services/adapters";
import cpuContract from "../../gpu/sam3d/fixtures/cpu-contract.json";
import type { Scene } from "../../shared/scene";

let user: TestUser,
  other: TestUser,
  scene: Scene,
  imageKey: string,
  sent: GenerationMessage[];
let runpod: { path: string; body: unknown; auth: string | null }[];
let status: Record<string, unknown>;
let runStatus = 200;
const restore: (() => void)[] = [];
const ENDPOINT = "https://api.runpod.ai/v2/ep-1";
const vars = ["SAM3D_ENDPOINT", "SAM3D_API_KEY", "PUBLIC_ORIGIN"] as const;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("sam3d@example.test");
  other = await registerUser("sam3d-other@example.test");
  const p = await requestAs(
    user,
    "/api/projects",
    json("POST", {
      title: "Café",
      category: "interior-design",
      chatType: "concept",
    }),
  );
  const projectId = ((await p.json()) as { id: string }).id;
  const s = await requestAs(
    user,
    `/api/projects/${projectId}/scenes`,
    json("POST", { title: "Café", bounds: { width: 10, depth: 8, height: 4 } }),
  );
  scene = (await s.json()) as Scene;
  const up = await requestAs(user, "/api/assets", {
    method: "POST",
    headers: { "Content-Type": "image/png" },
    body: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9]),
  });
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
    runpod.push({
      path,
      body: init?.body ? JSON.parse(String(init.body)) : null,
      auth: new Headers(init?.headers).get("Authorization"),
    });
    if (path === "/run")
      return Response.json(
        { id: "rp-1", status: "IN_QUEUE" },
        { status: runStatus },
      );
    if (path.startsWith("/cancel/"))
      return Response.json({ id: "rp-1", status: "CANCELLED" });
    return Response.json(status);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  while (restore.length) restore.pop()!();
  for (const v of vars) delete (env as unknown as Record<string, string>)[v];
});

function configure({ confirm = true, price = true } = {}) {
  // A deterministic test-only price, not a production hosting quote.
  if (price && !priceTable.some((r) => r.provider === "sam3d")) {
    const fixture = {
      kind: "image_layout",
      provider: "sam3d",
      quality: "draft" as const,
      credits: 16,
      minutes: 5,
    };
    priceTable.push(fixture);
    restore.push(() => {
      priceTable.splice(priceTable.indexOf(fixture), 1);
    });
  }
  Object.assign(env, {
    SAM3D_ENDPOINT: ENDPOINT,
    SAM3D_API_KEY: "rp-key",
    PUBLIC_ORIGIN: "https://example.com",
  });
  if (confirm)
    restore.push(
      overrideProvider("sam3d", {
        termsStatus: "confirmed",
        checkedOn: "2026-12-07",
        doc: "SAM 3D Objects",
      }),
    );
}
const start = (as = user) =>
  requestAs(
    as,
    `/api/scenes/${scene.id}/image-layouts`,
    json("POST", { assetKey: imageKey }),
  );
async function run(message: GenerationMessage) {
  const calls = { retried: 0 };
  await handleGenerationBatch(
    {
      queue: "test",
      messages: [
        {
          id: message.jobId,
          timestamp: new Date(),
          body: message,
          attempts: 1,
          ack() {},
          retry() {
            calls.retried++;
          },
        },
      ],
      ackAll() {},
      retryAll() {},
    } as unknown as MessageBatch<GenerationMessage>,
    env,
  );
  return calls;
}
const poll = (jobId: string) =>
  runDurableObjectAlarm(
    env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(jobId)),
  );
const row = (id: string) =>
  env.DB.prepare("SELECT * FROM generation_jobs WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
/** Upload a file the way the GPU host does: PUT to the signed URL plus a name. */
function testGlb(label = "fixture") {
  const encoded = new TextEncoder().encode(
    JSON.stringify({
      asset: { version: "2.0" },
      meshes: [{ name: label, primitives: [{ attributes: {} }] }],
    }),
  );
  const json = new Uint8Array(Math.ceil(encoded.length / 4) * 4).fill(32);
  json.set(encoded);
  const bytes = new Uint8Array(20 + json.length),
    view = new DataView(bytes.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, bytes.length, true);
  view.setUint32(12, json.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(json, 20);
  return bytes;
}
const testPly = new TextEncoder().encode(
  "ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n",
);
const digest = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
const upload = async (
  uploadUrl: string,
  name: string,
  bytes = name.endsWith(".ply") ? testPly : testGlb(),
  headers: Record<string, string> = {},
) =>
  request(new URL(`${uploadUrl}/${name}`).pathname, {
    method: "PUT",
    body: bytes,
    headers: {
      "Content-Length": String(bytes.length),
      "X-Content-SHA256": await digest(bytes),
      ...headers,
    },
  });
async function accessForJob() {
  configure();
  const { jobId } = (await (await start()).json()) as { jobId: string };
  return {
    jobId,
    ...(await hostAccess(env.SESSION_SECRET, "https://example.com", {
      imageKey,
      uploadPrefix: `users/${user.id}/layouts/${jobId}/`,
    })),
  };
}

const PIXEL = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
describe("host poses to layout", () => {
  it("turns camera-space poses into a floor-standing, centred layout with mesh keys", () => {
    const layout = hostToLayout(
      hostOutputSchema.parse(hostFixture),
      "users/u/layouts/job-1/",
    );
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
    const rotated = hostToLayout(
      hostOutputSchema.parse({
        ...hostFixture,
        objects: [
          {
            ...hostFixture.objects[0],
            extent: [0.987654321, 0.876543219, 1.23456789],
            rotation_wxyz: [0.3, 0.2, 0.7, -0.5],
          },
        ],
      }),
      "users/u/layouts/job/",
    );
    expect(proposeLayout(scene, "job", rotated, 0.37)[0].state).toBe("ok");
  });

  it("rejects output outside the contract", () => {
    expect(
      hostOutputSchema.safeParse({ ...hostFixture, version: 1 }).success,
    ).toBe(false);
    expect(
      hostOutputSchema.safeParse({
        ...hostFixture,
        objects: [{ ...hostFixture.objects[0], glb: "../x.glb" }],
      }).success,
    ).toBe(false);
    expect(
      hostOutputSchema.safeParse({
        ...hostFixture,
        objects: [{ ...hostFixture.objects[0], extent: [0, 1, 1] }],
      }).success,
    ).toBe(false);
    expect(
      hostOutputSchema.safeParse({ ...hostFixture, objects: [] }).success,
    ).toBe(false);
  });
});

describe("signed host file URLs", () => {
  it("verifies its own tokens and refuses forged, altered or expired ones", async () => {
    const token = await signHostGrant("s", {
      m: "GET",
      k: "users/a/x.png",
      u: "a",
      j: "j",
      e: Date.now() + 1000,
    });
    expect(await verifyHostGrant("s", token)).toMatchObject({
      m: "GET",
      k: "users/a/x.png",
    });
    expect(await verifyHostGrant("other", token)).toBeNull();
    const [payload, sig] = token.split(".");
    const forged = btoa(
      JSON.stringify({ m: "GET", k: "users/b/x.png", e: Date.now() + 1000 }),
    ).replace(/=+$/, "");
    expect(await verifyHostGrant("s", `${forged}.${sig}`)).toBeNull();
    expect(await verifyHostGrant("s", `${payload}.${sig}.x`)).toBeNull();
    expect(await verifyHostGrant("s", token, Date.now() + 2000)).toBeNull();
  });

  it("serves the one granted file without a session and refuses the wrong method or a bad token", async () => {
    const access = await accessForJob();
    expect(Date.parse(access.expiresAt) - Date.now()).toBeLessThanOrEqual(
      HOST_URL_TTL_MS,
    );
    const got = await request(new URL(access.imageUrl).pathname);
    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9]),
    );
    // A sketch goes out as its picture, without the strokes kept inside it (#1231).
    const { k: key } = JSON.parse(atob(new URL(access.imageUrl).pathname.split("/").at(-1)!.split(".")[0].replace(/-/g, "+").replace(/_/g, "/"))) as { k: string };
    await env.BUCKET.put(key, withDrawing(PIXEL, drawingDocument([], null))!, { httpMetadata: { contentType: "image/png" } });
    const sketch = await request(new URL(access.imageUrl).pathname);
    expect(sketch.headers.get("Content-Length")).toBe(String(PIXEL.length));
    expect(new Uint8Array(await sketch.arrayBuffer())).toEqual(PIXEL);
    // The upload token cannot read, the read token cannot upload.
    expect((await request(new URL(access.uploadUrl).pathname)).status).toBe(
      403,
    );
    expect((await upload(access.imageUrl, "a.glb")).status).toBe(403);
    expect((await request("/api/host-files/not.atoken")).status).toBe(403);
    // A session cookie is not a substitute for the token.
    expect((await requestAs(user, "/api/host-files/x.y")).status).toBe(403);
  });

  it("stores uploads under the granted folder only, with a length, a safe name and no overwrite", async () => {
    const { uploadUrl, jobId } = await accessForJob();
    const prefix = `users/${user.id}/layouts/${jobId}/`;
    const ok = await upload(uploadUrl, "chair-1.glb");
    expect(ok.status).toBe(201);
    expect(await env.BUCKET.head(`${prefix}chair-1.glb`)).not.toBeNull();
    expect((await upload(uploadUrl, "chair-1.glb")).status).toBe(409);
    expect((await upload(uploadUrl, "chair.exe")).status).toBe(400);
    expect((await upload(uploadUrl, "..%2Fx.glb")).status).toBe(400);
    const path = new URL(`${uploadUrl}/big.glb`).pathname;
    expect(
      (
        await request(path, {
          method: "PUT",
          body: "x",
          headers: { "Content-Length": String(200 * 1024 * 1024) },
        })
      ).status,
    ).toBe(413);
  });
});

describe("image to layout on SAM 3D", () => {
  it("is not configured without the endpoint, key and origin, and writes nothing", async () => {
    const res = await start();
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /not configured/,
    );
    Object.assign(env, { SAM3D_ENDPOINT: ENDPOINT, SAM3D_API_KEY: "rp-key" });
    expect((await start()).status).toBe(503); // PUBLIC_ORIGIN missing
    expect(sent).toHaveLength(0);
    expect(runpod).toHaveLength(0);
  });

  it("refuses while the sam3d register row is unconfirmed, even when configured", async () => {
    configure({ confirm: false });
    const res = await start();
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /not cleared/,
    );
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{
        n: number;
      }>())!.n,
    ).toBe(0);
  });

  it("shows the price first, runs the host, stores its meshes and applies them as visual-only drafts", async () => {
    configure();
    const est = (await (
      await requestAs(user, `/api/scenes/${scene.id}/image-layouts/estimate`)
    ).json()) as Record<string, unknown>;
    expect(est).toMatchObject({
      configured: true,
      provider: "sam3d",
      price: { credits: 16, minutes: 5 },
    });
    const res = await start();
    expect(res.status).toBe(202);
    const { jobId, costCredits } = (await res.json()) as {
      jobId: string;
      costCredits: number;
    };
    expect(costCredits).toBe(16);
    expect(await row(jobId)).toMatchObject({
      provider: "sam3d",
      cost_credits: 16,
      quality: "draft",
    });

    await run(sent[0]);
    const runCall = runpod[0] as {
      path: string;
      body: { input: Record<string, string | number> };
      auth: string;
    };
    expect(runCall.path).toBe("/run");
    expect(runCall.auth).toBe("Bearer rp-key");
    expect(runCall.body.input).toMatchObject({ contract: 2, max_objects: 12 });
    expect(JSON.stringify(runCall.body)).not.toContain("rp-key");
    // The host reads the image and uploads its meshes through the signed URLs.
    expect(
      (await request(new URL(String(runCall.body.input.image_url)).pathname))
        .status,
    ).toBe(200);
    const uploadUrl = String(runCall.body.input.upload_url);
    for (const name of ["chair-1.glb", "chair-1.ply", "table-1.glb"])
      expect((await upload(uploadUrl, name)).status).toBe(201);

    await poll(jobId);
    const done = await row(jobId);
    expect(done).toMatchObject({
      status: "succeeded",
      r2_key: `users/${user.id}/layouts/${jobId}/layout.json`,
    });
    expect(JSON.parse(String(done!.output_keys))).toEqual([
      `users/${user.id}/layouts/${jobId}/layout.json`,
      `users/${user.id}/layouts/${jobId}/chair-1.glb`,
      `users/${user.id}/layouts/${jobId}/chair-1.ply`,
      `users/${user.id}/layouts/${jobId}/table-1.glb`,
    ]);

    const proposal = (await (
      await requestAs(user, `/api/scenes/${scene.id}/image-layouts/${jobId}`)
    ).json()) as {
      revision: number;
      objects: {
        sourceId: string;
        objectId: string;
        asset: string | null;
        state: string;
      }[];
    };
    expect(proposal.objects.map((o) => [o.sourceId, o.asset])).toEqual([
      ["chair-1", `users/${user.id}/layouts/${jobId}/chair-1.glb`],
      ["table-1", `users/${user.id}/layouts/${jobId}/table-1.glb`],
    ]);
    const apply = await requestAs(
      user,
      `/api/scenes/${scene.id}/image-layouts/${jobId}/apply`,
      json("POST", {
        baseRevision: proposal.revision,
        objectIds: ["chair-1", "table-1"],
      }),
    );
    expect(apply.status).toBe(200);
    const after = (await (
      await requestAs(user, `/api/scenes/${scene.id}`)
    ).json()) as Scene;
    const chair = after.objects.find(
      (o) => o.id === proposal.objects[0].objectId,
    )!;
    expect(
      after.objects.every(
        (o) => o.parentId === null && o.provenance === "visual only",
      ),
    ).toBe(true);
    expect(chair).toMatchObject({
      asset: `users/${user.id}/layouts/${jobId}/chair-1.glb`,
      status: "draft",
      provenance: "visual only",
    });
  });

  it("fails the job when the host output breaks the contract or names a file it never uploaded", async () => {
    configure();
    status = {
      id: "rp-1",
      status: "COMPLETED",
      output: { ...hostFixture, frame: "opengl" },
    };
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
    expect(await row(jobId)).toMatchObject({
      status: "failed",
      error: "SAM 3D host job failed: CUDA out of memory",
    });

    runStatus = 429;
    await start();
    const calls = await run(sent[1]);
    expect(calls.retried).toBe(1);
  });

  it("cancels: the row fails, the host job is cancelled and nothing is proposed", async () => {
    configure();
    status = { id: "rp-1", status: "IN_PROGRESS" };
    const { jobId } = (await (await start()).json()) as { jobId: string };
    await run(sent[0]);
    expect(
      (
        await requestAs(
          other,
          `/api/scenes/${scene.id}/image-layouts/${jobId}/cancel`,
          { method: "POST" },
        )
      ).status,
    ).toBe(404);
    const res = await requestAs(
      user,
      `/api/scenes/${scene.id}/image-layouts/${jobId}/cancel`,
      { method: "POST" },
    );
    expect(res.status).toBe(200);
    expect(runpod.at(-1)!.path).toBe("/cancel/rp-1");
    expect(await row(jobId)).toMatchObject({
      status: "failed",
      error: "Cancelled",
    });
    status = { id: "rp-1", status: "COMPLETED", output: hostFixture };
    await poll(jobId);
    expect(await row(jobId)).toMatchObject({ status: "failed" });
    expect(
      (
        await requestAs(
          user,
          `/api/scenes/${scene.id}/image-layouts/${jobId}/cancel`,
          { method: "POST" },
        )
      ).status,
    ).toBe(409);
  });
});

describe("SAM 3D deployment boundary regressions", () => {
  it("has no invented production price and requires approved measurements", async () => {
    configure({ price: false });
    expect(
      (await (
        await requestAs(user, `/api/scenes/${scene.id}/image-layouts/estimate`)
      ).json()) as any,
    ).toMatchObject({ configured: true, price: null });
    expect((await start()).status).toBe(503);
    expect(sent).toHaveLength(0);
    expect(runpod).toHaveLength(0);
  });

  it("reads the recorded CPU contract without claiming recorded GPU inference", () => {
    const parsed = hostOutputSchema.parse(cpuContract);
    const result = hostToLayout(parsed, "users/u/layouts/job/");
    expect(result.objects[0].rotation).toEqual({ x: 0, y: 0, z: 0 });
    expect(result.objects[0].centre.y).toBe(0.5);
    for (const bad of [
      { ...hostFixture.objects[0], rotation_wxyz: [0, 0, 0, 0] },
      { ...hostFixture.objects[0], glb: "chair.ply" },
      { ...hostFixture.objects[0], ply: "chair.glb" },
    ])
      expect(
        hostOutputSchema.safeParse({ ...hostFixture, objects: [bad] }).success,
      ).toBe(false);
    expect(
      hostOutputSchema.safeParse({
        ...hostFixture,
        objects: [hostFixture.objects[0], hostFixture.objects[0]],
      }).success,
    ).toBe(false);
  });

  it("expires exactly at the deadline, rejects excessive tokens and enforces the job scope", async () => {
    const grant = {
      m: "GET" as const,
      k: "users/a/x.png",
      u: "a",
      j: "j",
      e: 1234,
    };
    const token = await signHostGrant("s", grant);
    expect(await verifyHostGrant("s", token, 1233)).not.toBeNull();
    expect(await verifyHostGrant("s", token, 1234)).toBeNull();
    expect(await verifyHostGrant("s", "x".repeat(5000))).toBeNull();
    expect(
      await verifyHostGrant(
        "s",
        await signHostGrant("s", { ...grant, k: "users/b/x.png" }),
        1233,
      ),
    ).toBeNull();
    await expect(
      hostAccess("s", "http://example.com", {
        imageKey: "users/a/x.png",
        uploadPrefix: "users/a/layouts/j/",
      }),
    ).rejects.toThrow(/HTTPS/);
  });

  it("rejects malformed, truncated and corrupt files, and cannot overwrite concurrently", async () => {
    const { uploadUrl, jobId } = await accessForJob();
    const folder = `users/${user.id}/layouts/${jobId}/`;
    for (const [name, bytes, headers] of [
      ["bad.glb", new TextEncoder().encode("not a valid glb"), {}],
      ["bad.ply", new TextEncoder().encode("not a ply"), {}],
      [
        "short.glb",
        testGlb(),
        { "Content-Length": String(testGlb().length + 1) },
      ],
      ["corrupt.glb", testGlb(), { "X-Content-SHA256": "0".repeat(64) }],
    ] as const) {
      expect((await upload(uploadUrl, name, bytes, headers)).status).toBe(400);
      expect(await env.BUCKET.head(folder + name)).toBeNull();
    }
    const results = await Promise.all([
      upload(uploadUrl, "race.glb", testGlb("a")),
      upload(uploadUrl, "race.glb", testGlb("b")),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const stored = await env.BUCKET.get(folder + "race.glb");
    expect(stored!.customMetadata!.sha256).toBe(
      await digest(new Uint8Array(await stored!.arrayBuffer())),
    );
    const conflict = results.find((r) => r.status === 409)!;
    expect(((await conflict.json()) as any).sha256).toBe(
      stored!.customMetadata!.sha256,
    );
  });

  it("revokes read/upload links after cancellation and cleans an upload cancelled in flight", async () => {
    const { uploadUrl, imageUrl, jobId } = await accessForJob();
    const original = env.BUCKET.put.bind(env.BUCKET);
    vi.spyOn(env.BUCKET, "put").mockImplementation(
      async (...args: Parameters<typeof env.BUCKET.put>) => {
        const stored = await original(...args);
        await env.DB.prepare(
          "UPDATE generation_jobs SET status = 'failed', error = 'Cancelled' WHERE id = ?",
        )
          .bind(jobId)
          .run();
        return stored;
      },
    );
    expect((await upload(uploadUrl, "cancelled.glb")).status).toBe(403);
    expect(
      await env.BUCKET.head(`users/${user.id}/layouts/${jobId}/cancelled.glb`),
    ).toBeNull();
    expect((await request(new URL(imageUrl).pathname)).status).toBe(403);
    expect((await upload(uploadUrl, "later.glb")).status).toBe(403);
  });

  it("does not resubmit a host submission with an unknown outcome", async () => {
    configure();
    const { jobId } = (await (await start()).json()) as { jobId: string };
    runStatus = 503;
    expect((await run(sent[0])).retried).toBe(0);
    expect(await row(jobId)).toMatchObject({ status: "failed" });
    expect(String((await row(jobId))!.error)).toMatch(/outcome is unknown/);
    expect(runpod.filter((call) => call.path === "/run")).toHaveLength(1);
    await run(sent[0]);
    expect(runpod.filter((call) => call.path === "/run")).toHaveLength(1);
  });

  it("claims duplicate deliveries and preserves cancellation during /run", async () => {
    configure();
    const { jobId } = (await (await start()).json()) as { jobId: string };
    const original = vi.mocked(fetch).getMockImplementation()!;
    let release!: () => void, reached!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith("/run")) {
        reached();
        await gate;
      }
      return original(input, init);
    });
    const pending = startJob(sent[0], env);
    await entered;
    expect(await startJob(sent[0], env)).toBe("skipped");
    expect(
      (
        await requestAs(
          user,
          `/api/scenes/${scene.id}/image-layouts/${jobId}/cancel`,
          { method: "POST" },
        )
      ).status,
    ).toBe(200);
    release();
    expect(await pending).toBe("skipped");
    expect(await row(jobId)).toMatchObject({
      status: "failed",
      error: "Cancelled",
    });
    expect(runpod.filter((call) => call.path === "/run")).toHaveLength(1);
    expect(runpod.some((call) => call.path === "/cancel/rp-1")).toBe(true);
  });

  it("detects interrupted submissions and bounds host execution/status calls", async () => {
    const { jobId } = await accessForJob();
    const stub = env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(jobId));
    await stub.fetch("https://do/prepare", {
      method: "POST",
      body: JSON.stringify({
        jobId,
        userId: user.id,
        kind: "image_layout",
        provider: "sam3d",
        sceneId: scene.id,
        objectId: null,
        taskId: "",
        stage: "submitting",
      }),
    });
    // Simulate the dispatch claim followed by a process interruption before /run.
    await env.DB.prepare("UPDATE generation_jobs SET status = 'running' WHERE id = ?").bind(jobId).run();
    await poll(jobId);
    expect(await row(jobId)).toMatchObject({ status: "failed" });
    expect(String((await row(jobId))!.error)).toMatch(/Submission interrupted/);
    expect(runpod).toHaveLength(0);
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return original(input, init);
    });
    await sam3dLayout.start(
      "rp-key",
      {
        jobId: "j",
        userId: user.id,
        prompt: "x",
        quality: "draft",
        host: {
          imageUrl: "https://example.com/a",
          uploadUrl: "https://example.com/b",
          expiresAt: "2099-01-01",
        },
      },
      { endpoint: ENDPOINT },
    );
    expect(runpod.at(-1)!.body).toMatchObject({
      policy: { executionTimeout: 1_200_000, ttl: 1_800_000 },
    });
  });
});

it("preserves cancellation while a completion is storing files", async () => {
  const { jobId } = await accessForJob();
  await run(sent[0]);
  const input = (runpod[0].body as { input: { upload_url: string } }).input;
  for (const name of ["chair-1.glb", "chair-1.ply", "table-1.glb"])
    expect((await upload(input.upload_url, name)).status).toBe(201);
  const original = env.BUCKET.put.bind(env.BUCKET);
  vi.spyOn(env.BUCKET, "put").mockImplementation(
    async (...args: Parameters<typeof env.BUCKET.put>) => {
      const stored = await original(...args);
      if (String(args[0]).endsWith("layout.json"))
        await env.DB.prepare(
          "UPDATE generation_jobs SET status = 'failed', error = 'Cancelled' WHERE id = ?",
        )
          .bind(jobId)
          .run();
      return stored;
    },
  );
  await poll(jobId);
  expect(await row(jobId)).toMatchObject({
    status: "failed",
    error: "Cancelled",
  });
  expect(
    await (
      await requestAs(user, `/api/scenes/${scene.id}/image-layouts/${jobId}`)
    ).json(),
  ).toMatchObject({ status: "failed", objects: [] });
});

it("bounds malformed host payloads and sanitizes network failures", async () => {
  const input = {
    jobId: "j",
    userId: user.id,
    prompt: "x",
    quality: "draft" as const,
    host: {
      imageUrl: "https://example.com/a",
      uploadUrl: "https://example.com/b",
      expiresAt: "2099-01-01",
    },
  };
  vi.mocked(fetch).mockRejectedValue(new Error("secret-key-and-signed-url"));
  await expect(
    sam3dLayout.start("test-key", input, { endpoint: ENDPOINT }),
  ).rejects.toMatchObject({
    status: 409,
    message:
      "Layout submission outcome is unknown; inspect the host before retrying.",
  });
  vi.mocked(fetch).mockResolvedValue(new Response("x".repeat(128 * 1024 + 1)));
  await expect(
    sam3dLayout.start("test-key", input, { endpoint: ENDPOINT }),
  ).rejects.toMatchObject({ status: 409 });
});

it("refuses oversized input before a host submission is queued", async () => {
  configure();
  const head = (await env.BUCKET.head(imageKey))!;
  vi.spyOn(env.BUCKET, "head").mockResolvedValue({
    ...head,
    size: 21 * 1024 * 1024,
    writeHttpMetadata: head.writeHttpMetadata.bind(head),
  });
  expect((await start()).status).toBe(413);
  expect(sent).toHaveLength(0);
  expect(runpod).toHaveLength(0);
});

// Independent S08 capability/transport matrix; all files and providers are mocked.
describe("host capability integration matrix",()=>{
  it("binds GET to the recorded input, not another file owned by the same user",async()=>{
    const access=await accessForJob(),key=`users/${user.id}/different.png`;
    await env.BUCKET.put(key,new Uint8Array([1,2,3]));
    const token=await signHostGrant(env.SESSION_SECRET,{m:"GET",k:key,u:user.id,j:access.jobId,e:Date.now()+60_000});
    expect((await request(`/api/host-files/${token}`)).status).toBe(403);
    expect((await request(new URL(access.imageUrl).pathname)).status).toBe(200);
  });
  it("stops serving a project file whose safety check is withdrawn",async()=>{
    const access=await accessForJob(),digest="b".repeat(64);
    const project=(await env.DB.prepare("SELECT s.project_id FROM scenes s JOIN generation_jobs g ON g.scene_id=s.id WHERE g.id=?").bind(access.jobId).first<string>("project_id"))!;
    const key=`users/${user.id}/projects/${project}/files/${digest}`;
    await env.BUCKET.put(key,new Uint8Array([1,2,3]));
    await env.DB.prepare("UPDATE generation_jobs SET request_json=json_set(request_json,'$.referenceKey',?) WHERE id=?").bind(key,access.jobId).run();
    await env.DB.prepare(`INSERT INTO project_media_versions (project_id,tenant_id,source_id,revision,digest,byte_length,policy_version,verifier,media_type,state,attempts,created_at,updated_at)
      VALUES (?,?,'project-file:synthetic:image/png',?,?,3,'v','synthetic','image/png','released',1,1,1)`).bind(project,user.id,digest,digest).run();
    const path=`/api/host-files/${await signHostGrant(env.SESSION_SECRET,{m:"GET",k:key,u:user.id,j:access.jobId,e:Date.now()+60_000})}`;
    expect((await request(path)).status).toBe(200);
    await revokeProjectFile(env,user.id,project,digest);
    expect((await request(path)).status).toBe(404);
  });
  it("rejects malformed lengths, wrong content types and unsafe names",async()=>{
    const access=await accessForJob();
    for(const length of ["0x100","1e3","+100","100.0","-1","0"])
      expect((await upload(access.uploadUrl,"length.glb",testGlb(),{"Content-Length":length})).status).toBe(411);
    expect((await upload(access.uploadUrl,"wrong.glb",testGlb(),{"Content-Type":"text/html"})).status).toBe(415);
    for(const name of ["%2e%2e%2fescape.glb","foreign%2fescape.glb","bad%00.glb","a.exe","a.GLB"]){
      const result=await upload(access.uploadUrl,name);
      expect([400,404]).toContain(result.status);
    }
    expect((await upload(access.uploadUrl,"valid.glb",testGlb(),{"Content-Type":"model/gltf-binary"})).status).toBe(201);
  });
  it("rejects expired and cross-user/job grants and wrong methods without a session",async()=>{
    const access=await accessForJob();
    for(const grant of [
      {m:"GET" as const,k:imageKey,u:user.id,j:access.jobId,e:Date.now()-1},
      {m:"GET" as const,k:imageKey,u:other.id,j:access.jobId,e:Date.now()+60_000},
      {m:"PUT" as const,p:`users/${user.id}/layouts/another/`,u:user.id,j:access.jobId,e:Date.now()+60_000},
    ]){
      const token=await signHostGrant(env.SESSION_SECRET,grant);
      expect((await request(`/api/host-files/${token}`)).status).toBe(403);
    }
    for(const method of ["POST","PATCH","DELETE"])
      expect((await request(new URL(access.imageUrl).pathname,{method})).status).toBe(404);
  });
  it("rejects an interrupted body without retaining an object or preventing a safe retry",async()=>{
    const access=await accessForJob(),bytes=testGlb();let first=true;
    const stream=new ReadableStream<Uint8Array>({pull(controller){if(first){first=false;controller.enqueue(bytes.slice(0,-4));}else controller.error(new Error("Disconnected"));}});
    const path=new URL(`${access.uploadUrl}/interrupt.glb`).pathname;
    const result=await request(path,{method:"PUT",body:stream,headers:{"Content-Length":String(bytes.length),"X-Content-SHA256":await digest(bytes)}});
    expect(result.status).toBe(400);
    expect(await env.BUCKET.head(`users/${user.id}/layouts/${access.jobId}/interrupt.glb`)).toBeNull();
    expect((await upload(access.uploadUrl,"interrupt.glb",bytes)).status).toBe(201);
    expect((await upload(access.uploadUrl,"interrupt.glb",bytes)).status).toBe(409);
  });
  it("revokes both capabilities when their source scene is deleted",async()=>{
    const access=await accessForJob();
    expect((await requestAs(user,`/api/scenes/${scene.id}`,{method:"DELETE"})).status).toBe(204);
    expect((await request(new URL(access.imageUrl).pathname)).status).toBe(403);
    expect((await upload(access.uploadUrl,"late.glb")).status).toBe(403);
  });
});

it("fails closed when the host signing secret is absent",async()=>{
  const grant={m:"GET" as const,k:"users/a/input.png",u:"a",j:"j",e:Date.now()+60_000};
  await expect(signHostGrant("",grant)).rejects.toThrow(/not configured/);
  expect(await verifyHostGrant("","anything.signature")).toBeNull();
  configure();const previous=env.SESSION_SECRET;
  try{env.SESSION_SECRET="";expect(adapterProblem(env,sam3dLayout)).toMatch(/SESSION_SECRET/);}
  finally{env.SESSION_SECRET=previous;}
});
