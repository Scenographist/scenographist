/**
 * Breakdown runs (#6): price before the call, reference images behind the
 * register, retry of a failed run, and recovery of an interrupted run or
 * confirmation. The model is injected; Workers AI is not used.
 */
import { drawingDocument, withDrawing } from "../../shared/drawing/document";
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../index";
import { registerUser, requestAs, json, resetDatabase, type TestUser } from "./helpers";
import type { Breakdown } from "../../shared/breakdown";
import type { Scene } from "../../shared/scene";
import { revokeProjectFile } from "../services/file-scan";
import { overrideProvider } from "../services/providers";
import { priceTable } from "../services/pricing";
import {
  BREAKDOWN_MODEL,
  BREAKDOWN_VISION_MODEL,
  STALE_WORKING_MS,
  type BreakdownRun,
} from "../services/breakdown";

const brief =
  "INT. ORBITAL OPERA HOUSE, NIGHT. A circular stage under a floating ring truss. Stepped platforms rise toward a proscenium of brushed steel. The chorus enters from below.";
const fixture = {
  header: { period: "future", mood: "night", palette: ["#444444"], performerCount: 4 },
  rows: [
    {
      element: "Stepped platform",
      type: "set" as const,
      quantity: 2,
      size: { width: 3, depth: 2, height: 1 },
      material: "brushed steel",
      sourcePhrase: "Stepped platforms",
    },
  ],
  missing: [],
};
let user: TestUser, projectId: string;
const pngBytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII="), c => c.charCodeAt(0));
const runs: BreakdownRun[] = [];
let failNext = 0;
const app = createApp(async (_env, _b, run) => {
  runs.push(run);
  if (failNext > 0) {
    failNext--;
    throw new Error("provider down");
  }
  return fixture;
});
const restore: Array<() => void> = [];
async function call(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Cookie", user.cookie);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
}
const input = (referenceKeys: string[] = []) => ({ projectId, brief, discipline: "stage", referenceKeys });
const old = () => new Date(Date.now() - STALE_WORKING_MS - 1000).toISOString();

beforeEach(async () => {
  await resetDatabase();
  runs.length = 0;
  failNext = 0;
  user = await registerUser("runs@example.test");
  const p = await requestAs(
    user,
    "/api/projects",
    json("POST", { title: "Opera", category: "stage-design", chatType: "concept" }),
  );
  projectId = ((await p.json()) as { id: string }).id;
});
afterEach(() => {
  while (restore.length) restore.pop()!();
});

const PIXEL = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
it("prices a breakdown from the price table before any model call", async () => {
  const text = (await (await call("/api/breakdowns/price")).json()) as any;
  expect(text).toMatchObject({ state: "known", credits: 1, unit: "credits", usd: 0.02, model: BREAKDOWN_MODEL, readsImages: false });
  expect(text.imagesNote).toBeNull();
  // References are stored only while the vision row is unconfirmed.
  const stored = (await (await call("/api/breakdowns/price?references=2")).json()) as any;
  expect(stored.credits).toBe(1);
  expect(stored.readsImages).toBe(false);
  expect(stored.imagesNote).toMatch(/not read: .*not cleared/);
  restore.push(overrideProvider("workersai-vision", { termsStatus: "confirmed", checkedOn: "2026-12-07", doc: "vision" }));
  const vision = (await (await call("/api/breakdowns/price?references=2")).json()) as any;
  expect(vision).toMatchObject({ credits: 2, usd: 0.04, model: BREAKDOWN_VISION_MODEL, readsImages: true, imagesNote: null });
  expect((await call("/api/breakdowns/price?references=7")).status).toBe(400);
  expect((await call("/api/breakdowns/price?references=x")).status).toBe(400);
  expect(runs).toHaveLength(0);
});

it("records the quoted credits and the text model when references are stored only", async () => {
  const key = `users/${user.id}/ref.png`;
  await env.BUCKET.put(key, pngBytes, { httpMetadata: { contentType: "image/png" } });
  const res = await call("/api/breakdowns", json("POST", input([key])));
  expect(res.status).toBe(201);
  const b = (await res.json()) as Breakdown & { price: any };
  expect(b.quotedCredits).toBe(1);
  expect(b.modelId).toBe(BREAKDOWN_MODEL);
  expect(runs[0]).toEqual({ model: BREAKDOWN_MODEL, images: [], accountId: user.id });
  expect(b.price.imagesNote).toContain("not read");
});

it("sends readable reference images to the vision model once its row is confirmed", async () => {
  restore.push(overrideProvider("workersai-vision", { termsStatus: "confirmed", checkedOn: "2026-12-07", doc: "vision" }));
  const png = `users/${user.id}/ref.png`,
    gif = `users/${user.id}/anim.gif`;
  await env.BUCKET.put(png, pngBytes, { httpMetadata: { contentType: "image/png" } });
  await env.BUCKET.put(gif, new Uint8Array([71, 73, 70]), { httpMetadata: { contentType: "image/gif" } });
  const b = (await (await call("/api/breakdowns", json("POST", input([png])))).json()) as Breakdown;
  expect(b.status).toBe("draft");
  expect(b.modelId).toBe(BREAKDOWN_VISION_MODEL);
  expect(b.quotedCredits).toBe(2);
  expect(runs[0].model).toBe(BREAKDOWN_VISION_MODEL);
  // Unsupported GIFs are refused before any run, rather than silently skipped.
  expect((await call("/api/breakdowns", json("POST", input([gif])))).status).toBe(400);
  expect(runs).toHaveLength(1);
  expect(runs[0].images).toEqual([`data:image/png;base64,${btoa(String.fromCharCode(...pngBytes))}`]);
  // A sketch goes as its picture: its strokes, erased ones too, stay here (#1231).
  const sketch = withDrawing(PIXEL, drawingDocument([{ type: "line", points: [{ x: 1, y: 1 }], endPoint: { x: 9, y: 9 }, color: "#000000", strokeWidth: 3, erase: true }], null))!;
  await env.BUCKET.put(png, sketch, { httpMetadata: { contentType: "image/png" } });
  expect((await call("/api/breakdowns", json("POST", input([png])))).status).toBe(201);
  expect(runs[1].images).toEqual([`data:image/png;base64,${btoa(String.fromCharCode(...PIXEL))}`]);
  // Rows from images still carry the assumed tag unless the brief has the phrase.
  expect(b.rows[0].assumed).toBe(false);
});

it("does not send an image whose safety check is withdrawn while it is read (#363)", async () => {
  restore.push(overrideProvider("workersai-vision", { termsStatus: "confirmed", checkedOn: "2026-12-07", doc: "vision" }));
  const digest = "a".repeat(64), key = `users/${user.id}/projects/${projectId}/files/${digest}`;
  await env.BUCKET.put(key, pngBytes, { httpMetadata: { contentType: "image/png" } });
  await env.DB.prepare(`INSERT INTO project_media_versions (project_id,tenant_id,source_id,revision,digest,byte_length,policy_version,verifier,media_type,state,attempts,created_at,updated_at)
    VALUES (?,?,'project-file:synthetic:image/png',?,?,3,'v','synthetic','image/png','released',1,1,1)`).bind(projectId, user.id, digest, digest).run();
  const get = env.BUCKET.get.bind(env.BUCKET) as (name: string, options?: unknown) => Promise<unknown>;
  // The first read only looks at the header; the second reads the whole image.
  const spy = vi.spyOn(env.BUCKET, "get").mockImplementation((async (name: string, options?: unknown) => {
    const object = await get(name, options);
    if (name === key && !options) await revokeProjectFile(env, user.id, projectId, digest);
    return object;
  }) as never);
  const res = await call("/api/breakdowns", json("POST", input([key])));
  spy.mockRestore();
  expect([res.status, runs]).toEqual([422, []]);
});

it("retries a failed run once, with its stored brief", async () => {
  failNext = 1;
  const failed = await call("/api/breakdowns", json("POST", input()));
  expect(failed.status).toBe(503);
  const id = ((await failed.json()) as any).details.breakdownId as string;
  const retried = await call(`/api/breakdowns/${id}/retry`, json("POST", {}));
  expect(retried.status).toBe(200);
  const b = (await retried.json()) as Breakdown;
  expect(b.status).toBe("draft");
  expect(b.error).toBeNull();
  expect(runs).toHaveLength(2);
  // Only a failed breakdown can be retried; a draft is not run again.
  expect((await call(`/api/breakdowns/${id}/retry`, json("POST", {}))).status).toBe(409);
  expect((await call(`/api/breakdowns/${id}/retry`, json("POST", { extra: 1 }))).status).toBe(400);
  expect(runs).toHaveLength(2);
});

it("refuses a second retry while one is running and hides others' breakdowns", async () => {
  failNext = 1;
  const id = ((await (await call("/api/breakdowns", json("POST", input()))).json()) as any).details.breakdownId;
  await env.DB.prepare("UPDATE breakdowns SET status='working', updated_at=? WHERE id=?")
    .bind(new Date().toISOString(), id)
    .run();
  expect((await call(`/api/breakdowns/${id}/retry`, json("POST", {}))).status).toBe(409);
  const stranger = await registerUser("stranger@example.test");
  const res = await app.fetch(
    new Request(`https://example.com/api/breakdowns/${id}/retry`, {
      ...json("POST", {}),
      headers: { "Content-Type": "application/json", Cookie: stranger.cookie },
    }),
    env,
  );
  expect(res.status).toBe(404);
  const anon = await app.fetch(new Request(`https://example.com/api/breakdowns/${id}/retry`, json("POST", {})), env);
  expect(anon.status).toBe(401);
});

it("marks an interrupted model run failed instead of working forever", async () => {
  const b = (await (await call("/api/breakdowns", json("POST", input()))).json()) as Breakdown;
  await env.DB.prepare("UPDATE breakdowns SET status='working', rows='[]', updated_at=? WHERE id=?")
    .bind(old(), b.id)
    .run();
  const read = (await (await call(`/api/breakdowns/${b.id}`)).json()) as Breakdown;
  expect(read.status).toBe("failed");
  expect(read.error).toContain("interrupted");
  // A recent working row is left alone.
  await env.DB.prepare("UPDATE breakdowns SET status='working', updated_at=? WHERE id=?")
    .bind(new Date().toISOString(), b.id)
    .run();
  expect(((await (await call(`/api/breakdowns/${b.id}`)).json()) as Breakdown).status).toBe("working");
});

it("rolls an interrupted confirmation back to draft when no objects were written", async () => {
  const b = (await (await call("/api/breakdowns", json("POST", input()))).json()) as Breakdown;
  // A scene was created, then the process stopped before the objects were written.
  const created = await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Half" }));
  const half = (await created.json()) as Scene;
  await env.DB.prepare("UPDATE breakdowns SET status='working', scene_id=?, updated_at=? WHERE id=?")
    .bind(half.id, old(), b.id)
    .run();
  const read = (await (await call(`/api/breakdowns/${b.id}`)).json()) as Breakdown;
  expect(read.status).toBe("draft");
  expect(read.sceneId).toBeNull();
  const gone = await env.DB.prepare("SELECT id FROM scenes WHERE id=?").bind(half.id).first();
  expect(gone).toBeNull();
  // It can then be confirmed normally.
  const confirmed = await call(`/api/breakdowns/${b.id}/confirm`, json("POST", {}));
  expect(confirmed.status).toBe(200);
  expect(((await confirmed.json()) as Scene).objects).toHaveLength(2);
});

it("finishes an interrupted confirmation whose objects were written", async () => {
  const b = (await (await call("/api/breakdowns", json("POST", input()))).json()) as Breakdown;
  const scene = (await (await call(`/api/breakdowns/${b.id}/confirm`, json("POST", {}))).json()) as Scene;
  await env.DB.prepare("UPDATE breakdowns SET status='working', updated_at=? WHERE id=?")
    .bind(old(), b.id)
    .run();
  const read = (await (await call(`/api/breakdowns/${b.id}`)).json()) as Breakdown;
  expect(read.status).toBe("confirmed");
  expect(read.sceneId).toBe(scene.id);
  // Confirming again returns the same scene; nothing is written twice.
  const again = (await (await call(`/api/breakdowns/${b.id}/confirm`, json("POST", {}))).json()) as Scene;
  expect(again.id).toBe(scene.id);
  expect(again.objects).toHaveLength(2);
});

it.each([false, true])("does not let an interrupted model overwrite a recovered retry (failure: %s)", async (staleFailure) => {
  let finish!: (value: unknown) => void;
  const delayed = createApp(() => new Promise((resolve, reject) => { finish = value => staleFailure ? reject(new Error("late provider failure")) : resolve(value); }));
  const pending = delayed.fetch(new Request("https://example.com/api/breakdowns", {
    ...json("POST", input()), headers: { "Content-Type": "application/json", Cookie: user.cookie },
  }), env);
  await vi.waitFor(async () => expect(await env.DB.prepare("SELECT id FROM breakdowns WHERE status='working'").first()).not.toBeNull());
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  const record = await env.DB.prepare("SELECT id FROM breakdowns LIMIT 1").first<{id:string}>();
  await env.DB.prepare("UPDATE breakdowns SET updated_at=? WHERE id=?").bind(old(), record!.id).run();
  expect(((await (await call(`/api/breakdowns/${record!.id}`)).json()) as Breakdown).status).toBe("failed");
  expect((await call(`/api/breakdowns/${record!.id}/retry`, json("POST", {}))).status).toBe(200);
  finish({ ...fixture, header: { ...fixture.header, mood: "stale result" } });
  expect((await pending).status).toBe(staleFailure ? 503 : 409);
  const current = await (await call(`/api/breakdowns/${record!.id}`)).json() as Breakdown;
  expect(current.status).toBe("draft");
  expect(current.header.mood).toBe("night");
});

it("still opens and edits drafts after the model that wrote them has no price (#453)", async () => {
  const written = (await (await call("/api/breakdowns", json("POST", input()))).json()) as Breakdown;
  const rows = fixture.rows;
  const removed = priceTable.splice(0, priceTable.length, ...priceTable.filter(r => r.kind !== "breakdown"));
  restore.push(() => { priceTable.splice(0, priceTable.length, ...removed); });
  expect((await call("/api/breakdowns/price")).status).toBe(400);
  const opened = await call(`/api/breakdowns/${written.id}`);
  expect(opened.status).toBe(200);
  expect(await opened.json()).toMatchObject({ rows: written.rows, quotedCredits: 1, price: { state: "unavailable", reason: "price_missing", model: BREAKDOWN_MODEL } });
  const edited = await call(`/api/breakdowns/${written.id}`, json("PATCH", { rows: [{ ...rows[0], quantity: 3 }] }));
  expect(edited.status, await edited.clone().text()).toBe(200);
  // Writing one by hand needs no price either.
  const manual = await call("/api/breakdowns/manual", json("POST", { projectId, brief, discipline: "stage", rows }));
  expect(manual.status, await manual.clone().text()).toBe(201);
  expect(await manual.json()).toMatchObject({ price: { state: "known", credits: 0 } });
});
