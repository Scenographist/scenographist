/**
 * #6: a designer's edits survive readback and confirmation under a recorded
 * provider response. Covers what #249 did not: the override reaches the scene
 * objects, unedited rows keep verified source offsets, designer-added rows stay
 * assumed, lengths stay canonical metres, and the quote is neither repeated nor
 * accumulated. No AI binding is invoked.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import compatibility from "../../evals/breakdown/compatibility.json";
import { createApp } from "../index";
import { decodeBreakdownResponse } from "../services/breakdown";
import type { Breakdown } from "../../shared/breakdown";
import { validateScene, type Scene } from "../../shared/scene";
import { METRES_PER_FOOT } from "../../shared/units";
import { json, registerUser, resetDatabase, type TestUser } from "./helpers";

type Read = Breakdown & { price: { credits: number }; summary: { elementCount: number } };
const fixture = compatibility.find((c) => c.id === "units-centimetres")!;
let user: TestUser, projectId: string, calls = 0;
const app = createApp(async () => { calls++; return decodeBreakdownResponse(JSON.stringify(fixture.response)); });
const call = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers); headers.set("Cookie", user.cookie);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
};
const stored = (id: string) => env.DB.prepare("SELECT quoted_credits, model_id, status FROM breakdowns WHERE id=?").bind(id).first();
beforeEach(async () => {
  await resetDatabase(); calls = 0;
  user = await registerUser("designer-readback@example.test");
  projectId = ((await (await call("/api/projects", json("POST", { title: "Readback", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
});

it("keeps a deliberate designer override, source provenance, canonical metres and one quote through confirmation", async () => {
  const created = await call("/api/breakdowns", json("POST", { projectId, brief: fixture.brief, discipline: fixture.discipline, fixedDimensions: fixture.fixedDimensions }));
  expect(created.status).toBe(201);
  const draft = (await created.json()) as Read;
  const quote = await stored(draft.id);
  expect(quote).toMatchObject({ quoted_credits: 1, status: "draft" });
  expect(draft.price.credits).toBe(1);
  const benchSource = draft.rows[0].source;
  expect(fixture.brief.slice(benchSource!.start, benchSource!.end)).toBe("two oak benches");

  // The designer widens the benches against the brief's "180 cm wide", enters the
  // lectern height in feet (the UI commits canonical metres), and adds a row.
  const eightFeet = 8 * METRES_PER_FOOT;
  const rows = draft.rows.map(({ source, assumed, ...row }) => row);
  rows[0] = { ...rows[0], size: { ...rows[0].size, width: 2 }, material: "ash" };
  rows[1] = { ...rows[1], size: { ...rows[1].size, height: eightFeet } };
  rows.push({ element: "Music stand", type: "prop", quantity: 1, size: { width: 0.5, depth: 0.4, height: 1.2 }, material: "", sourcePhrase: null });
  const patched = await call(`/api/breakdowns/${draft.id}`, json("PATCH", { rows }));
  expect(patched.status).toBe(200);

  const readback = (await (await call(`/api/breakdowns/${draft.id}`)).json()) as Read;
  expect(readback.rows.map((r) => [r.element, r.size, r.material, r.sourcePhrase, r.source, r.assumed])).toEqual([
    ["Bench", { width: 2, depth: 0.45, height: 0.45 }, "ash", "two oak benches", benchSource, false],
    ["Lectern", { width: 0.6, depth: 0.5, height: eightFeet }, "", "one lectern", draft.rows[1].source, false],
    ["Music stand", { width: 0.5, depth: 0.4, height: 1.2 }, "", null, null, true],
  ]);
  expect(readback.summary.elementCount).toBe(4);
  expect(readback).toMatchObject({ status: "draft", quotedCredits: 1, modelId: quote!.model_id });

  const confirmed = await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
  expect(confirmed.status).toBe(200);
  const scene = (await confirmed.json()) as Scene;
  expect(validateScene(scene)).toEqual([]);
  expect(scene.bounds).toEqual(fixture.fixedDimensions);
  expect(scene.objects.map((o) => [o.role, o.size, o.material, o.provenance])).toEqual([
    ["Bench", { width: 2, depth: 0.45, height: 0.45 }, "ash", "exact"],
    ["Bench", { width: 2, depth: 0.45, height: 0.45 }, "ash", "exact"],
    ["Lectern", { width: 0.6, depth: 0.5, height: eightFeet }, null, "exact"],
    ["Music stand", { width: 0.5, depth: 0.4, height: 1.2 }, null, "exact"],
  ]);

  // After confirmation: the same rows, one quote, one model call, idempotent confirm, no more edits.
  const after = (await (await call(`/api/breakdowns/${draft.id}`)).json()) as Read;
  expect(after).toMatchObject({ status: "confirmed", sceneId: scene.id, quotedCredits: 1 });
  expect(after.rows).toEqual(readback.rows);
  expect(await (await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}))).json()).toEqual(scene);
  expect((await call(`/api/breakdowns/${draft.id}`, json("PATCH", { rows }))).status).toBe(409);
  expect((await call(`/api/breakdowns/${draft.id}/retry`, json("POST", {}))).status).toBe(409);
  expect(calls).toBe(1);
  expect(await stored(draft.id)).toMatchObject({ quoted_credits: 1, status: "confirmed" });
  // The objects, then Take 1 made current.
  expect((await env.DB.prepare("SELECT count(*) AS n FROM scene_operations WHERE scene_id=?").bind(scene.id).first<{ n: number }>())!.n).toBe(2);
});
