import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { drawingDocument, withDrawing } from "../../shared/drawing/document";
import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from "vitest";
import { pricePictures } from "./fixtures/picture-prices";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { registerAdapter, type ProviderAdapter } from "../services/adapters";
import { overrideProvider } from "../services/providers";
import { handleGenerationBatch, RUNNING_CAP, type GenerationMessage } from "../queue";
import { buildObjectPrompt, OBJECT_PROMPT_LIMIT } from "../services/generation";
import { estimate, priceFor } from "../services/pricing";
import type { GenerationJob } from "../../shared/dress";
import { fitRatio } from "../../shared/dress";
import type { Scene } from "../../shared/scene";
import { providerGlb } from "./fixtures/provider-assets";

/** A provider stand-in behind the adapter interface; no provider key is set in tests. */
const fake: ProviderAdapter & { polls: number; fail: boolean } = {
  kind: "object",
  provider: "tripo",
  secret: "TRIPO_API_KEY",
  polls: 0,
  fail: false,
  async start(_key, input) {
    return { taskId: `task-${input.jobId}`, stage: "fake", quality: input.quality };
  },
  async poll() {
    fake.polls++;
    if (fake.fail) return { status: "failed", error: "Provider refused: prompt flagged" };
    return {
      status: "succeeded",
      progress: 100,
      outputs: [
        { url: "https://provider.test/model.glb", format: "glb" },
        { url: "https://provider.test/model.obj", format: "obj" },
      ],
      thumbnailUrl: "https://provider.test/thumb.png",
    };
  },
};

let user: TestUser, other: TestUser, scene: Scene, sent: GenerationMessage[];
const restore: (() => unknown)[] = [];
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("dress@example.test");
  other = await registerUser("other@example.test");
  scene = await createScene(user);
  const res = await edit(user, scene.id, [
    { type: "add", object: { ...primitive("platform", "deck", { position: { x: -4, y: 0.5, z: 0 } }), role: "bar counter", size: { width: 3.2, depth: 0.9, height: 1 } } },
    { type: "add", object: primitive("column", "column", { position: { x: 4, y: 1.5, z: 0 } }) },
    { type: "add", object: primitive("figure", "figure", { position: { x: 0, y: 0.875, z: 4 } }) },
  ]);
  expect(res.status).toBe(200);
  scene = await getScene(user, scene.id);
  sent = [];
  fake.polls = 0;
  fake.fail = false;
  restore.push(
    registerAdapter(fake),
    overrideProvider("tripo", { termsStatus: "confirmed", checkedOn: "2026-12-04", doc: "Tripo" }),
  );
  (env as { TRIPO_API_KEY?: string }).TRIPO_API_KEY = "fake-key";
  delete (env as { MESHY_API_KEY?: string }).MESHY_API_KEY;
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => {
    sent.push(body as GenerationMessage);
    return undefined as never;
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://provider.test/"))
      {const bytes=providerGlb();return new Response(bytes,{headers:{"Content-Length":String(bytes.length)}});}
    throw new Error(`Unexpected fetch ${url}`);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  while (restore.length) restore.pop()!();
  delete (env as { TRIPO_API_KEY?: string }).TRIPO_API_KEY;
});

const PIXEL = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
const dressOne = (objectId: string, body: Record<string, unknown> = {}) =>
  requestAs(user, `/api/scenes/${scene.id}/dress`, json("POST", { objectId, quality: "draft", provider: "tripo", ...body }));
const jobRows = async () =>
  (await env.DB.prepare("SELECT * FROM generation_jobs ORDER BY created_at").all<Record<string, unknown>>()).results;

async function run(message: GenerationMessage) {
  const acks: string[] = [];
  await handleGenerationBatch(
    {
      queue: "test",
      messages: [
        {
          id: message.jobId,
          timestamp: new Date(),
          body: message,
          attempts: 1,
          ack: () => acks.push("ack"),
          retry: () => acks.push("retry"),
        },
      ],
      ackAll() {},
      retryAll() {},
    } as unknown as MessageBatch<GenerationMessage>,
    env,
  );
  return acks;
}
async function complete(jobId: string) {
  const stub = env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(jobId));
  await runDurableObjectAlarm(stub);
}

describe("dress access", () => {
  it("requires a session and returns 404 for another user's scene", async () => {
    expect((await request(`/api/scenes/${scene.id}/dress`, json("POST", { objectId: "deck", quality: "draft" }))).status).toBe(401);
    const res = await requestAs(other, `/api/scenes/${scene.id}/dress`, json("POST", { objectId: "deck", quality: "draft" }));
    expect(res.status).toBe(404);
    expect((await requestAs(other, `/api/scenes/${scene.id}/estimate`, json("POST", { objects: [{ objectId: "deck", quality: "draft" }] }))).status).toBe(404);
    expect((await requestAs(other, `/api/scenes/${scene.id}/dress/jobs`)).status).toBe(404);
  });

  it("rejects unknown fields and undressable kinds", async () => {
    expect((await dressOne("deck", { colour: "red" })).status).toBe(400);
    expect((await dressOne("figure")).status).toBe(400);
    expect((await dressOne("missing")).status).toBe(400);
  });

  it("returns 503 when the selected provider's secret is unset", async () => {
    const res = await requestAs(user, `/api/scenes/${scene.id}/dress`, json("POST", { objectId: "deck", quality: "draft", provider: "meshy" }));
    expect(res.status).toBe(503);
    expect((await jobRows()).length).toBe(0);
  });
});

describe("one job per object per run", () => {
  it("creates one row and one queue message carrying scene and object ids", async () => {
    const res = await dressOne("deck");
    expect(res.status).toBe(202);
    const job = (await res.json()) as GenerationJob;
    expect(job).toMatchObject({ kind: "object", sceneId: scene.id, objectId: "deck", provider: "tripo", quality: "draft", status: "queued" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "object", jobId: job.id, sceneId: scene.id, objectId: "deck", provider: "tripo" });
    expect((await jobRows()).length).toBe(1);
  });

  it("Dress all creates one job per checked object and charges the estimate", async () => {
    const objects = [
      { objectId: "deck", quality: "draft", provider: "tripo" },
      { objectId: "column", quality: "final", provider: "tripo" },
    ];
    const quote = (await (await requestAs(user, `/api/scenes/${scene.id}/estimate`, json("POST", { objects }))).json()) as {
      objects: { credits: number }[];
      totalCredits: number;
      totalMinutes: number;
    };
    expect(quote.totalCredits).toBe(quote.objects.reduce((s, o) => s + o.credits, 0));
    expect(quote.totalCredits).toBe(priceFor("object", "tripo", "draft").credits + priceFor("object", "tripo", "final").credits);
    const res = await requestAs(user, `/api/scenes/${scene.id}/dress-all`, json("POST", { objects }));
    expect(res.status).toBe(202);
    const body = (await res.json()) as { jobs: GenerationJob[]; totalCredits: number; batchId: string };
    expect(body.jobs.map((j) => j.objectId)).toEqual(["deck", "column"]);
    expect(sent).toHaveLength(2);
    const rows = await jobRows();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.batch_id === body.batchId && r.scene_id === scene.id)).toBe(true);
    expect(rows.reduce((s, r) => s + Number(r.cost_credits), 0)).toBe(quote.totalCredits);
    expect(body.totalCredits).toBe(quote.totalCredits);
  });

  it("lists the scene's jobs and credits spent in the shape the Studio reads", async () => {
    const job = (await (await dressOne("deck")).json()) as GenerationJob;
    const res = await requestAs(user, `/api/scenes/${scene.id}/dress/jobs`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { jobs: GenerationJob[]; creditsSpent: number };
    expect(body.jobs.map((j) => j.id)).toEqual([job.id]);
    expect(body.jobs[0]).toMatchObject({ objectId: "deck", status: "queued" });
    expect(body.creditsSpent).toBe(job.costCredits);
  });

  it("refuses the whole run when any provider is not configured", async () => {
    const res = await requestAs(user, `/api/scenes/${scene.id}/dress-all`, json("POST", { objects: [
      { objectId: "deck", quality: "draft", provider: "tripo" },
      { objectId: "column", quality: "draft", provider: "meshy" },
    ] }));
    expect(res.status).toBe(503);
    expect((await jobRows()).length).toBe(0);
    expect(sent).toHaveLength(0);
  });
});

describe("job lifecycle through the fake adapter", () => {
  it("sends a drawing as its picture, without its strokes (#1231)", async () => {
    onTestFinished(pricePictures());
    const referenceKey = `users/${user.id}/ref/sketch.png`, start = vi.spyOn(fake, "start");
    await env.BUCKET.put(referenceKey, withDrawing(PIXEL, drawingDocument([], null))!, { httpMetadata: { contentType: "image/png" } });
    expect((await dressOne("deck", { referenceKey })).ok).toBe(true);
    await run(sent[0]);
    expect(start.mock.calls[0][1].imageUrl).toBe(`data:image/png;base64,${btoa(String.fromCharCode(...PIXEL))}`);
  });

  it("runs with MESHY_API_KEY unset, stores every variant and keeps the box when chosen", async () => {
    const job = (await (await dressOne("deck")).json()) as GenerationJob;
    expect(await run(sent[0])).toEqual(["ack"]);
    let row = (await jobRows())[0];
    expect(row.status).toBe("running");
    expect(row.provider).toBe("tripo");
    expect(row.started_at).toBeTruthy();
    await complete(job.id);
    row = (await jobRows())[0];
    expect(row.status).toBe("succeeded");
    const keys = JSON.parse(String(row.output_keys)) as string[];
    expect(keys).toEqual([`users/${user.id}/models/${job.id}.glb`, `users/${user.id}/models/${job.id}.obj`]);
    expect((await env.BUCKET.head(keys[0]))!.httpMetadata!.contentType).toBe("model/gltf-binary");
    expect((await env.BUCKET.head(keys[1]))!.httpMetadata!.contentType).toBe("model/obj");
    expect(row.thumbnail_key).toBe(`users/${user.id}/models/${job.id}-thumbnail.png`);
    expect(row.finished_at).toBeTruthy();
    expect(row.triangle_count).toBeNull();

    // Choose works with Structure locked on and never moves the object.
    const before = (await getScene(user, scene.id)).objects.find((o) => o.id === "deck")!;
    await edit(user, scene.id, [{ type: "set scene setting", key: "blockout", value: { structureLocked: true, centreLine: 0, settingLine: 0, northAngle: 0 } }]);
    const chosen = await requestAs(user, `/api/jobs/${job.id}/choose`, json("POST", {}));
    expect(chosen.status).toBe(200);
    const after = (await getScene(user, scene.id)).objects.find((o) => o.id === "deck")!;
    expect(after.position).toEqual(before.position);
    expect(after.rotation).toEqual(before.rotation);
    expect(after.size).toEqual(before.size);
    expect(after.asset).toBe(keys[0]);
    expect(after.status).toBe("draft");
    expect(after.provenance).toBe("visual only");
    expect((await getScene(user, scene.id)).objects.find((o) => o.id === "column")!.provenance).toBe("exact");
  });

  it("attaches a result only to the scene the designer compared, and only from the current attempt (#547)", async () => {
    const job = (await (await dressOne("deck")).json()) as GenerationJob;
    await run(sent[0]);
    await complete(job.id);
    const choose = (body: unknown) => requestAs(user, `/api/jobs/${job.id}/choose`, json("POST", body));
    const seen = (await getScene(user, scene.id)).revision;
    await edit(user, scene.id, [{ type: "set notes", id: "deck", notes: "made narrower" }]);
    const moved = await getScene(user, scene.id);
    const stale = await choose({ baseRevision: seen });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ details: { revision: moved.revision } });
    expect(await getScene(user, scene.id)).toEqual(moved);
    expect((await choose({ baseRevision: "4" })).status).toBe(400);

    expect((await choose({ baseRevision: moved.revision })).status).toBe(200);
    const chosen = await getScene(user, scene.id);
    // The same request again (lost response) answers without a second edit.
    expect((await choose({ baseRevision: moved.revision })).status).toBe(200);
    expect(await getScene(user, scene.id)).toEqual(chosen);

    await edit(user, scene.id, [{ type: "set asset", id: "deck", asset: null }]);
    await env.DB.prepare("UPDATE generation_jobs SET superseded_by = 'job-newer' WHERE id = ?").bind(job.id).run();
    expect((await choose({})).status).toBe(409);
    expect((await getScene(user, scene.id)).objects.find((o) => o.id === "deck")!.asset).toBeNull();
  });

  it("putting a result in starts no job and charges nothing, and an ordinary edit takes it out again", async () => {
    const job = (await (await dressOne("deck")).json()) as GenerationJob;
    await run(sent[0]);
    await complete(job.id);
    const before = await getScene(user, scene.id), deck = before.objects.find((o) => o.id === "deck")!;
    const spent = async () => ((await (await requestAs(user, `/api/scenes/${scene.id}/dress/jobs`)).json()) as { creditsSpent: number }).creditsSpent;
    const rows = await jobRows(), charged = await spent(), queued = sent.length;
    expect((await requestAs(user, `/api/jobs/${job.id}/choose`, json("POST", { baseRevision: before.revision }))).status).toBe(200);
    expect(await jobRows()).toEqual(rows);
    expect(await spent()).toBe(charged);
    expect(sent).toHaveLength(queued);
    expect((await edit(user, scene.id, [{ type: "set asset", id: "deck", asset: deck.asset }, { type: "set status", id: "deck", status: deck.status }])).status).toBe(200);
    // Only what is known about it stays: a generated model was in it.
    expect((await getScene(user, scene.id)).objects.find((o) => o.id === "deck")).toEqual({ ...deck, provenance: "visual only" });
  });

  describe("files that arrive after the job ended (#547)", () => {
    const files = async (jobId: string) =>
      (await env.BUCKET.list({ prefix: `users/${user.id}/models/${jobId}` })).objects.map((o) => o.key);
    const cancelJob = (jobId: string) => requestAs(user, `/api/jobs/${jobId}/cancel`, json("POST", {}));
    /** Run the poll with `during` happening while the second file downloads. */
    async function finishWith(during: (jobId: string) => Promise<unknown>) {
      const job = (await (await dressOne("deck")).json()) as GenerationJob;
      await run(sent[0]);
      const download = vi.mocked(globalThis.fetch).getMockImplementation()!;
      vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
        if (String(input instanceof Request ? input.url : input).endsWith("model.obj")) {
          expect(await files(job.id)).toHaveLength(1);
          await during(job.id);
        }
        return download(input, init);
      });
      await complete(job.id);
      return job.id;
    }

    it("removes them when a cancel wins during the copy, and never changes the scene", async () => {
      const before = await getScene(user, scene.id);
      const id = await finishWith(cancelJob);
      expect((await jobRows())[0]).toMatchObject({ status: "cancelled", r2_key: null, output_keys: "[]" });
      expect(await files(id)).toEqual([]);
      expect(await getScene(user, scene.id)).toEqual(before);
    });

    it("keeps them when the result was accepted first and the cancel is refused", async () => {
      const id = await finishWith(async () => undefined);
      expect((await cancelJob(id)).status).toBe(409);
      await complete(id);
      expect(await files(id)).toHaveLength(3);
      expect((await jobRows())[0].status).toBe("succeeded");
    });

    it("retries the removal when storage refuses it, until the files are gone", async () => {
      const refuse = vi.spyOn(env.BUCKET, "delete").mockRejectedValue(new Error("storage down"));
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const id = await finishWith(cancelJob);
      expect(await files(id)).toHaveLength(3);
      await complete(id);
      expect(await files(id)).toHaveLength(3);
      const status = async () => (await env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id)).fetch("https://do/status")).json();
      expect(await status()).toEqual({ job: null, unadmitted: expect.arrayContaining(await files(id)) });
      refuse.mockRestore();
      await complete(id);
      expect(await files(id)).toEqual([]);
      expect(await status()).toEqual({ job: null });
    });

    it("never removes an accepted file when the job stopped right after saving its row", async () => {
      const id = await finishWith(async () => undefined);
      const accepted = await files(id);
      const stray = `users/${user.id}/models/${id}.stray`;
      await env.BUCKET.put(stray, "late");
      await runInDurableObject(env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id)), async (_job, state) => {
        await state.storage.put("unadmitted", { jobId: id, userId: user.id, keys: [...accepted, stray], attempts: 0 });
        await state.storage.setAlarm(Date.now() + 60_000);
      });
      await complete(id);
      expect(await files(id)).toEqual(accepted);
    });

    it("removes files a host uploaded for a job that was cancelled", async () => {
      const at = (jobId: string) => `users/${user.id}/models/${jobId}/`;
      restore.push(registerAdapter({
        ...fake,
        prefix: ({ jobId }) => at(jobId),
        poll: async (_key, state) => {
          const jobId = state.taskId.replace("task-", "");
          await env.BUCKET.put(`${at(jobId)}part.glb`, "glb", { customMetadata: { source: "host", userId: user.id, jobId } });
          return { status: "succeeded", progress: 100, outputs: [
            { url: "", storedKey: `${at(jobId)}part.glb`, format: "glb" },
            { url: "https://provider.test/model.obj", format: "obj" },
          ] };
        },
      }));
      const id = await finishWith(cancelJob);
      expect((await jobRows())[0].status).toBe("cancelled");
      expect(await files(id)).toEqual([]);
    });

    it("removes the first file when a later one cannot be stored", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const id = await finishWith(async () => { throw new Error("connection lost"); });
      expect((await jobRows())[0]).toMatchObject({ status: "failed", output_keys: "[]" });
      expect(await files(id)).toEqual([]);
    });
  });

  it("retry creates one new row, supersedes the failed one and leaves the rest untouched", async () => {
    const res = await requestAs(user, `/api/scenes/${scene.id}/dress-all`, json("POST", { objects: [
      { objectId: "deck", quality: "draft", provider: "tripo" },
      { objectId: "column", quality: "draft", provider: "tripo" },
    ] }));
    const { jobs } = (await res.json()) as { jobs: GenerationJob[] };
    fake.fail = true;
    await run(sent[0]);
    await complete(jobs[0].id);
    const failed = (await (await requestAs(user, `/api/generate/jobs/${jobs[0].id}`)).json()) as { status: string; error: string };
    expect(failed.status).toBe("failed");
    expect(failed.error).toBe("Provider refused: prompt flagged");
    expect((await requestAs(other, `/api/jobs/${jobs[0].id}/retry`, json("POST", {}))).status).toBe(404);
    const retried = await requestAs(user, `/api/jobs/${jobs[0].id}/retry`, json("POST", {}));
    expect(retried.status).toBe(202);
    const next = (await retried.json()) as GenerationJob;
    const rows = await jobRows();
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.id === jobs[0].id)!.superseded_by).toBe(next.id);
    const untouched = rows.find((r) => r.id === jobs[1].id)!;
    expect(untouched.superseded_by).toBeNull();
    expect(untouched.status).toBe("queued");
    expect(sent).toHaveLength(3);
    expect(sent[2]).toMatchObject({ objectId: "deck", jobId: next.id });
    expect((await requestAs(user, `/api/jobs/${jobs[0].id}/retry`, json("POST", {}))).status).toBe(409);
  });

  it("fills the candidates strip through regenerate, up to four", async () => {
    const first = (await (await dressOne("deck")).json()) as GenerationJob;
    for (let i = 0; i < 4; i++)
      expect((await requestAs(user, `/api/jobs/${first.id}/regenerate`, json("POST", {}))).status).toBe(202);
    const candidates = (await (await requestAs(user, `/api/scenes/${scene.id}/objects/deck/candidates`)).json()) as GenerationJob[];
    expect(candidates).toHaveLength(4);
    expect(new Set(candidates.map((c) => c.candidateIndex)).size).toBe(4);
    expect(sent.slice(1).every((m) => "seed" in m)).toBe(true);
  });

  it("leaves a run above the per-user cap queued, not failed", async () => {
    const objects = Array.from({ length: RUNNING_CAP + 1 }, (_, i) => ({ id: `p${i}`, x: -10 + i * 2.5 }));
    await edit(user, scene.id, objects.map((o) => ({ type: "add", object: primitive("column", o.id, { position: { x: o.x, y: 1.5, z: -6 } }) })));
    const res = await requestAs(user, `/api/scenes/${scene.id}/dress-all`, json("POST", {
      objects: objects.map((o) => ({ objectId: o.id, quality: "draft", provider: "tripo" })),
    }));
    expect(res.status).toBe(202);
    const messages = [...sent];
    for (const m of messages) expect(await run(m)).toEqual(["ack"]);
    const rows = await jobRows();
    expect(rows.filter((r) => r.status === "running")).toHaveLength(RUNNING_CAP);
    expect(rows.filter((r) => r.status === "queued")).toHaveLength(1);
    expect(rows.filter((r) => r.status === "failed")).toHaveLength(0);
    // The capped message was put back on the queue with a delay.
    expect(sent.length).toBe(messages.length + 1);
  });
});

describe("measurements", () => {
  it("records triangle count and box for the owner, refusing others and bad values", async () => {
    const job = (await (await dressOne("deck")).json()) as GenerationJob;
    const body = { triangleCount: 12000, bbox: { width: 3.1, depth: 0.8, height: 1 } };
    expect((await requestAs(user, `/api/jobs/${job.id}/measure`, json("POST", body))).status).toBe(409);
    await run(sent[0]);
    await complete(job.id);
    expect((await requestAs(other, `/api/jobs/${job.id}/measure`, json("POST", body))).status).toBe(404);
    expect((await requestAs(user, `/api/jobs/${job.id}/measure`, json("POST", { ...body, triangleCount: -1 }))).status).toBe(400);
    expect((await requestAs(user, `/api/jobs/${job.id}/measure`, json("POST", { ...body, bbox: { width: 0, depth: 1, height: 1 } }))).status).toBe(400);
    const ok = await requestAs(user, `/api/jobs/${job.id}/measure`, json("POST", body));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as GenerationJob)).toMatchObject({ triangleCount: 12000, bbox: body.bbox });
  });
});

describe("pure dress modules", () => {
  it("builds an object prompt from role, style, material and proportions within 600 characters", () => {
    const prompt = buildObjectPrompt(
      { name: "Deck", role: "bar counter", material: "oak", size: { width: 3.2, depth: 0.9, height: 1.1 } },
      "art deco",
    );
    expect(prompt).toContain("bar counter");
    expect(prompt).toContain("art deco");
    expect(prompt).toContain("oak");
    expect(prompt).toContain("3.2 m wide, 0.9 m deep, 1.1 m tall");
    expect(prompt).toContain("no surroundings");
    const long = buildObjectPrompt({ name: "x", role: "y".repeat(2000), material: null, size: { width: 1, depth: 1, height: 1 } });
    expect(long.length).toBeLessThanOrEqual(OBJECT_PROMPT_LIMIT);
  });

  it("estimates as the sum of its rows", () => {
    const e = estimate([
      { objectId: "a", kind: "object", provider: "meshy", quality: "draft" },
      { objectId: "b", kind: "object", provider: "meshy", quality: "final" },
    ]);
    expect(e.totalCredits).toBe(e.objects[0].credits + e.objects[1].credits);
  });

  it("reports the fit of a uniformly scaled mesh", () => {
    expect(fitRatio({ width: 2, depth: 1, height: 1 }, { width: 2, depth: 1, height: 1 }).percent).toBe(100);
    expect(fitRatio({ width: 1, depth: 1, height: 1 }, { width: 2, depth: 1, height: 1 }).percent).toBe(50);
  });
});

it("requires a fresh quote when the recorded price changes before submission",async()=>{
  const job=await (await dressOne("deck")).json() as GenerationJob;
  const price=priceFor("object","tripo","draft"),old=price.credits;
  restore.push(()=>{price.credits=old;});price.credits=old+1;
  const submit=vi.spyOn(fake,"start");
  await run(sent[0]);expect(submit).not.toHaveBeenCalled();
  expect((await jobRows()).find(row=>row.id===job.id)).toMatchObject({status:"failed",error:expect.stringMatching(/quote.*changed/i)});
});
it("does not enter a potentially paid next-stage poll after its quote changes",async()=>{
  const job=await (await dressOne("deck")).json() as GenerationJob;await run(sent[0]);
  const price=priceFor("object","tripo","draft"),old=price.credits;
  restore.push(()=>{price.credits=old;});price.credits=old+1;
  await complete(job.id);expect(fake.polls).toBe(0);
  expect((await jobRows()).find(row=>row.id===job.id)).toMatchObject({status:"failed"});
});
