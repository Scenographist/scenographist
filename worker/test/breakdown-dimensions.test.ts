/**
 * #6: unsupported dimensions are refused at the route with nothing saved.
 * A venue outside (0, 10000] m refuses the create before a run is stored or a
 * model is called; a draft edit with one unsupported size or too many objects
 * refuses the whole edit, so neither its rows nor its header change, and the
 * untouched draft still confirms. Recorded provider response; no AI binding.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import compatibility from "../../evals/breakdown/compatibility.json";
import { createApp } from "../index";
import { decodeBreakdownResponse } from "../services/breakdown";
import { MAX_SCENE_OBJECTS } from "../../shared/scene";
import type { Breakdown } from "../../shared/breakdown";
import { json, registerUser, resetDatabase, type TestUser } from "./helpers";

const fixture = compatibility.find((c) => c.id === "units-centimetres")!;
const venue = fixture.fixedDimensions!;
let user: TestUser, projectId: string, calls = 0;
const app = createApp(async () => { calls++; return decodeBreakdownResponse(JSON.stringify(fixture.response)); });
const call = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers); headers.set("Cookie", user.cookie);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
};
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

beforeEach(async () => {
  await resetDatabase(); calls = 0;
  user = await registerUser("dimensions@example.test");
  projectId = ((await (await call("/api/projects", json("POST", { title: "Dimensions", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
});

it("refuses an unsupported venue before storing a run or calling the model", async () => {
  for (const fixedDimensions of [
    { ...venue, width: 0 },
    { ...venue, depth: -2 },
    { ...venue, height: 10_001 },
    { ...venue, width: "12" },
    { width: venue.width, depth: venue.depth },
  ]) {
    const res = await call("/api/breakdowns", json("POST", { projectId, brief: fixture.brief, discipline: fixture.discipline, fixedDimensions }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { details?: { breakdownId?: string } }).details?.breakdownId).toBeUndefined();
  }
  expect(await count("breakdowns")).toBe(0);
  expect(calls).toBe(0);
});

it("refuses a draft edit with an unsupported size or too many objects as a whole, then confirms the untouched draft", async () => {
  const created = await call("/api/breakdowns", json("POST", { projectId, brief: fixture.brief, discipline: fixture.discipline, fixedDimensions: venue }));
  expect(created.status).toBe(201);
  const draft = (await created.json()) as Breakdown;
  const rows = draft.rows.map(({ source, assumed, ...row }) => row);
  const header = { ...draft.header, mood: "Edited mood that must not be saved" };
  const edits = [
    rows.map((r, i) => (i === 0 ? { ...r, size: { ...r.size, width: 0 } } : r)),
    rows.map((r, i) => (i === rows.length - 1 ? { ...r, size: { ...r.size, height: 10_001 } } : r)),
    rows.map((r, i) => (i === 0 ? { ...r, size: { ...r.size, depth: "0.4" } } : r)),
    rows.map((r, i) => (i === 0 ? { ...r, quantity: MAX_SCENE_OBJECTS } : r)),
  ];
  for (const edited of edits) {
    const res = await call(`/api/breakdowns/${draft.id}`, json("PATCH", { rows: edited, header }));
    expect(res.status).toBe(400);
  }
  const after = (await (await call(`/api/breakdowns/${draft.id}`)).json()) as Breakdown;
  expect(after).toMatchObject({ status: "draft", rows: draft.rows, header: draft.header, updatedAt: draft.updatedAt });

  const confirmed = await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
  expect(confirmed.status).toBe(200);
  const scene = (await confirmed.json()) as { objects: unknown[] };
  expect(scene.objects).toHaveLength(draft.rows.reduce((n, r) => n + r.quantity, 0));
  expect(await count("scenes")).toBe(1);
  expect(calls).toBe(1);
});
