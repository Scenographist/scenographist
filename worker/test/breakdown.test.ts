import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { createApp } from "../index";
import {
  registerUser,
  requestAs,
  request,
  json,
  resetDatabase,
  type TestUser,
} from "./helpers";
import {
  normalizeBreakdownRows,
  layoutBreakdown,
  type Breakdown,
} from "../../shared/breakdown";
import type { Scene } from "../../shared/scene";
const brief =
  "INT. ORBITAL OPERA HOUSE, NIGHT. A circular stage under a floating ring truss. Stepped platforms rise toward a proscenium of brushed steel. The chorus enters from below.";
const row = {
  element: "Stepped platform",
  type: "set" as const,
  quantity: 2,
  size: { width: 3, depth: 2, height: 1 },
  material: "brushed steel",
  sourcePhrase: "Stepped platforms",
};
const fixture = {
  header: {
    period: "future",
    mood: "night",
    palette: ["#444444"],
    performerCount: 4,
  },
  rows: [row],
  missing: [],
};
let user: TestUser, other: TestUser, projectId: string;
const app = createApp(async () => fixture);
async function call(path: string, init: RequestInit = {}, as = user) {
  const headers = new Headers(init.headers);
  headers.set("Cookie", as.cookie);
  return app.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
    env,
  );
}
const input = () => ({
  projectId,
  brief,
  discipline: "stage",
  referenceKeys: [],
});
async function create() {
  const res = await call("/api/breakdowns", json("POST", input()));
  expect(res.status).toBe(201);
  return (await res.json()) as Breakdown;
}
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("brief@example.test");
  other = await registerUser("other@example.test");
  const p = await requestAs(
    user,
    "/api/projects",
    json("POST", {
      title: "Opera",
      category: "stage-design",
      chatType: "concept",
    }),
  );
  projectId = ((await p.json()) as { id: string }).id;
});
it("creates recorded structured rows without scene objects and confirms an exact batch", async () => {
  const b = await create();
  expect(b.status).toBe("draft");
  expect(b.rows[0].source).toEqual({
    start: brief.indexOf("Stepped platforms"),
    end: brief.indexOf("Stepped platforms") + "Stepped platforms".length,
  });
  expect(
    (
      await env.DB.prepare("SELECT count(*) AS n FROM scenes").first<{
        n: number;
      }>()
    )?.n,
  ).toBe(0);
  const confirmed = await call(
    `/api/breakdowns/${b.id}/confirm`,
    json("POST", {}),
  );
  expect(confirmed.status).toBe(200);
  const scene = (await confirmed.json()) as Scene;
  expect(scene.objects).toHaveLength(2);
  expect(
    scene.objects.every(
      (o) =>
        o.provenance === "exact" &&
        o.material === "brushed steel" &&
        o.status === "blockout",
    ),
  ).toBe(true);
  expect(scene.discipline).toBe("stage");
  const again = await call(`/api/breakdowns/${b.id}/confirm`, json("POST", {}));
  expect(((await again.json()) as Scene).id).toBe(scene.id);
  // The objects, then Take 1 made current.
  expect(
    (
      await env.DB.prepare(
        "SELECT count(*) AS n FROM scene_operations WHERE scene_id=?",
      )
        .bind(scene.id)
        .first<{ n: number }>()
    )?.n,
  ).toBe(2);
  expect(
    (
      await env.DB.prepare("SELECT count(*) AS n FROM generation_jobs").first<{
        n: number;
      }>()
    )?.n,
  ).toBe(0);
});
it("scopes reads, edits and confirmation and refuses client provenance", async () => {
  const b = await create();
  for (const init of [
    {},
    json("PATCH", { header: fixture.header }),
    json("POST", {}),
  ]) {
    const path = `/api/breakdowns/${b.id}${init.method === "POST" ? "/confirm" : ""}`;
    expect((await request(path, init)).status).toBe(401);
    expect((await call(path, init, other)).status).toBe(404);
  }
  expect(
    (
      await call(
        `/api/breakdowns/${b.id}/confirm`,
        json("POST", { provenance: "exact" }),
      )
    ).status,
  ).toBe(400);
});
it("rejects unknown input, seventh reference, foreign reference and short briefs", async () => {
  for (const body of [
    { ...input(), bad: true },
    { ...input(), referenceKeys: Array(7).fill(`users/${user.id}/a.png`) },
    { ...input(), referenceKeys: [`users/${other.id}/foreign.png`] },
  ])
    expect((await call("/api/breakdowns", json("POST", body))).status).toBe(
      400,
    );
  const res = await call(
    "/api/breakdowns",
    json("POST", { ...input(), brief: "A room" }),
  );
  expect(res.status).toBe(422);
  const body = (await res.json()) as any;
  expect(body.error).toContain("place");
  const failed = await call(`/api/breakdowns/${body.details.breakdownId}`);
  expect(((await failed.json()) as Breakdown).status).toBe("failed");
});
it("persists edits and working status and recomputes summary", async () => {
  const b = await create();
  const edit = await call(
    `/api/breakdowns/${b.id}`,
    json("PATCH", {
      rows: [
        {
          ...row,
          quantity: 3,
          material: "wood",
          size: { width: 2, depth: 1, height: 1 },
        },
      ],
      header: { ...fixture.header, mood: "warm" },
    }),
  );
  expect(edit.status).toBe(200);
  const read = (await (await call(`/api/breakdowns/${b.id}`)).json()) as any;
  expect(read.rows[0].material).toBe("wood");
  expect(read.summary.elementCount).toBe(3);
  expect(read.header.mood).toBe("warm");
  await env.DB.prepare("UPDATE breakdowns SET status='working' WHERE id=?")
    .bind(b.id)
    .run();
  expect(
    ((await (await call(`/api/breakdowns/${b.id}`)).json()) as Breakdown)
      .status,
  ).toBe("working");
});
it("records model and schema failures without fallback", async () => {
  for (const model of [
    async () => {
      throw new Error("provider");
    },
    async () => ({ not: "a breakdown" }),
  ]) {
    const broken = createApp(model);
    const response = await broken.fetch(
      new Request("https://example.com/api/breakdowns", {
        ...json("POST", input()),
        headers: { "Content-Type": "application/json", Cookie: user.cookie },
      }),
      env,
    );
    expect([502, 503]).toContain(response.status);
    const body = (await response.json()) as any;
    const read = (await (
      await call(`/api/breakdowns/${body.details.breakdownId}`)
    ).json()) as Breakdown;
    expect(read.status).toBe("failed");
    expect(read.error).toBeTruthy();
    expect(read.durationMs).not.toBeNull();
  }
});
it("refuses a packed layout outside fixed bounds without creating a scene", async () => {
  const b = await create();
  await env.DB.prepare("UPDATE breakdowns SET fixed_dimensions=? WHERE id=?")
    .bind(JSON.stringify({ width: 3, depth: 2, height: 1 }), b.id)
    .run();
  const confirm = await call(
    `/api/breakdowns/${b.id}/confirm`,
    json("POST", {}),
  );
  expect(confirm.status).toBe(422);
  expect(
    ((await confirm.json()) as any).details.some(
      (v: any) => v.code === "out-of-bounds",
    ),
  ).toBe(true);
  expect(
    (
      await env.DB.prepare("SELECT count(*) AS n FROM scenes").first<{
        n: number;
      }>()
    )?.n,
  ).toBe(0);
});
it("normalizes source phrases, rejects oversize rows and places people per unit", () => {
  const rows = normalizeBreakdownRows(
    [
      { ...row, sourcePhrase: "invented" },
      { ...row, sourcePhrase: null },
    ],
    brief,
  );
  expect(rows.every((r) => r.assumed && r.source === null)).toBe(true);
  expect(() =>
    normalizeBreakdownRows([row], brief, { width: 1, depth: 1, height: 1 }),
  ).toThrow("fixed dimensions");
  const people = normalizeBreakdownRows(
    [{ ...row, type: "people", quantity: 4 }],
    brief,
  );
  expect(layoutBreakdown(people).objects).toHaveLength(4);
});
