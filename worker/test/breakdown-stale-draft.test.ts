/**
 * #6 handoff from S03 (confirm-refusal.spec.ts, "a stale sheet does not confirm
 * rows another session changed"): PATCH and confirm take the updatedAt the
 * client reviewed. When another tab edited the draft since, both refuse with
 * 409 draft_changed and write nothing; after a reload the new draft confirms
 * once. Without the field the earlier behaviour holds, and a retry after a lost
 * acknowledgement still opens the one scene. Recorded response; no AI binding.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import compatibility from "../../evals/breakdown/compatibility.json";
import { createApp } from "../index";
import { decodeBreakdownResponse } from "../services/breakdown";
import type { Breakdown } from "../../shared/breakdown";
import { json, registerUser, resetDatabase, type TestUser } from "./helpers";

const fixture = compatibility.find((c) => c.id === "units-centimetres")!;
let user: TestUser, projectId: string;
const app = createApp(async () => decodeBreakdownResponse(JSON.stringify(fixture.response)));
const call = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers); headers.set("Cookie", user.cookie);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
};
const scenes = async () =>
  (await env.DB.prepare("SELECT count(*) AS n FROM scenes WHERE project_id=?").bind(projectId).first<{ n: number }>())!.n;
const read = async (id: string) => (await (await call(`/api/breakdowns/${id}`)).json()) as Breakdown;
const editable = (b: Breakdown, quantity?: number) =>
  b.rows.map(({ source, assumed, ...row }) => (quantity ? { ...row, quantity } : row));

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("stale-draft@example.test");
  projectId = ((await (await call("/api/projects", json("POST", { title: "Stale", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
});
async function draft() {
  const created = await call("/api/breakdowns", json("POST", { projectId, brief: fixture.brief, discipline: fixture.discipline, fixedDimensions: fixture.fixedDimensions }));
  expect(created.status).toBe(201);
  return (await created.json()) as Breakdown;
}

it("refuses to confirm or save over rows another tab changed after review, then confirms the reloaded draft once", async () => {
  const reviewed = await draft();
  // Tab B edits the quantities after tab A reviewed the draft.
  const other = await call(`/api/breakdowns/${reviewed.id}`, json("PATCH", { rows: editable(reviewed, 2), expectedUpdatedAt: reviewed.updatedAt }));
  expect(other.status).toBe(200);
  const changed = (await other.json()) as Breakdown;
  expect(changed.updatedAt).not.toBe(reviewed.updatedAt);

  // Tab A, still showing what it reviewed: its save and its confirm both refuse, naming the change.
  for (const [path, body] of [
    [`/api/breakdowns/${reviewed.id}`, { method: "PATCH", rows: editable(reviewed), expectedUpdatedAt: reviewed.updatedAt }],
    [`/api/breakdowns/${reviewed.id}/confirm`, { method: "POST", expectedUpdatedAt: reviewed.updatedAt }],
  ] as const) {
    const { method, ...payload } = body;
    const res = await call(path, json(method, payload));
    expect(res.status).toBe(409);
    const refusal = (await res.json()) as { error: string; details: Record<string, unknown> };
    expect(refusal.error).toMatch(/changed after you reviewed it/);
    expect(refusal.details).toEqual({ reason: "draft_changed", breakdownId: reviewed.id, updatedAt: changed.updatedAt });
  }
  expect(await scenes()).toBe(0);
  expect(await read(reviewed.id)).toMatchObject({ status: "draft", rows: changed.rows, updatedAt: changed.updatedAt });

  // After a reload tab A reviews the current draft and confirms it once; a retry
  // with the same (now stale) stamp opens the same scene instead of refusing.
  const confirmed = await call(`/api/breakdowns/${reviewed.id}/confirm`, json("POST", { expectedUpdatedAt: changed.updatedAt }));
  expect(confirmed.status).toBe(200);
  const scene = (await confirmed.json()) as { id: string; objects: unknown[] };
  expect(scene.objects).toHaveLength(changed.rows.reduce((n, r) => n + r.quantity, 0));
  const retried = await call(`/api/breakdowns/${reviewed.id}/confirm`, json("POST", { expectedUpdatedAt: changed.updatedAt }));
  expect(retried.status).toBe(200);
  expect(((await retried.json()) as { id: string }).id).toBe(scene.id);
  expect(await scenes()).toBe(1);
});

it("keeps every edit's updatedAt distinct, and clients that send no stamp behave as before", async () => {
  const first = await draft();
  let last = first.updatedAt;
  for (let i = 0; i < 5; i++) {
    const res = await call(`/api/breakdowns/${first.id}`, json("PATCH", { rows: editable(first, 1 + (i % 2)), expectedUpdatedAt: last }));
    expect(res.status).toBe(200);
    const next = ((await res.json()) as Breakdown).updatedAt;
    expect(Date.parse(next)).toBeGreaterThan(Date.parse(last));
    last = next;
  }
  expect((await call(`/api/breakdowns/${first.id}`, json("PATCH", { rows: editable(first, 1) }))).status).toBe(200);
  expect((await call(`/api/breakdowns/${first.id}/confirm`, json("POST", {}))).status).toBe(200);
  for (const bad of [{ expectedUpdatedAt: 1 }, { expectedUpdatedAt: "x".repeat(41) }, { other: true }])
    expect((await call(`/api/breakdowns/${first.id}/confirm`, json("POST", bad))).status).toBe(400);
});
