/**
 * Cross-contract fixture for #140's installer linkage (#138 → #140). Synthetic.
 *
 * A review thread on a journey stop (#212) and the visitor route sheet (#216)
 * both key stops by the saved plan's stable stop id. This pins the join a future
 * installer sheet can rely on, across revised takes, without adding sheet
 * columns: those wait for the Review and installation artboards (#149).
 *
 * - On the thread's own take, the sheet row for its stop has the thread's
 *   archived `number` and `zoneId`.
 * - On the latest take, the row for the same id has the thread's `latestNumber`.
 * - When the latest take removed the stop, the sheet has no row for it and the
 *   thread says `removed`.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { writeScene } from "../services/scene";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import type { Scene } from "../../shared/scene";
import { experienceOp, reorderExperienceStops, type SavedExperiencePlan } from "../../shared/lens/experience/saved";
import { ROUTE_HEADER } from "../../shared/lens/experience/packs";
import { savedPreset } from "../../tests/fixtures/experience/saved-preset";
import { contributor } from "../services/export/registry";
import { parseCsv } from "../services/export/csv";

let owner: TestUser, scene: Scene;
type Take = { id: string; number: number; name: string };
type Thread = { id: string; stopId: string | null; stop: { id: string; number: number; zoneId: string; latestNumber: number | null; removed: boolean; moved: boolean } | null };

beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("installer-owner@example.test");
  const p = await requestAs(owner, "/api/projects", json("POST", { title: "Synthetic", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(owner, `/api/projects/${projectId}/scenes`, json("POST", { title: "Hall" }))).json()) as Scene;
});

async function saveTake(plan: SavedExperiencePlan, name: string): Promise<Take> {
  const { revision } = (await env.DB.prepare("SELECT revision FROM scenes WHERE id = ?").bind(scene.id).first<{ revision: number }>())!;
  expect((await writeScene(env, owner.id, scene.id, { baseRevision: revision, ops: [experienceOp(plan)] } as never, "test", "drawn")).status).toBe(200);
  const take = await requestAs(owner, `/api/scenes/${scene.id}/takes`, json("POST", { name }));
  expect(take.status).toBe(201);
  return (await take.json()) as Take;
}
async function commentOn(stopIds: string[]) {
  const link = await requestAs(owner, `/api/scenes/${scene.id}/review-links`, json("POST", { access: "comment" }));
  expect(link.status).toBe(201);
  const { token } = (await link.json()) as { token: string };
  for (const stopId of stopIds)
    expect((await request(`/api/review/${token}/comments`, json("POST", { authorName: "Ada", body: `Check ${stopId}`, stopId }))).status).toBe(201);
}
async function threads() {
  const res = await requestAs(owner, `/api/scenes/${scene.id}/review`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { threads: Thread[] }).threads.filter((t) => t.stopId);
}
/** The visitor route sheet as the package writer produces it from a take's frozen snapshot. */
async function routeSheet(take: Take) {
  const row = await env.DB.prepare("SELECT snapshot FROM takes WHERE id = ?").bind(take.id).first<{ snapshot: string }>();
  const snapshot = JSON.parse(row!.snapshot) as Scene;
  const ctx = { env, userId: owner.id, sceneId: scene.id, scene: snapshot, options: { takeId: take.id } };
  const csv = (await contributor("experience-packs")!.write("experience/visitor-route.csv", snapshot, undefined, ctx)) as string;
  const [header, ...rows] = parseCsv(csv);
  expect(header).toEqual(ROUTE_HEADER);
  const at = (r: string[], h: string) => r[ROUTE_HEADER.indexOf(h)];
  return {
    byStop: new Map(rows.map((r) => [at(r, "Stop ID"), { stop: Number(at(r, "Stop")), zoneId: at(r, "Zone ID"), source: at(r, "Source") }])),
  };
}
const reordered = (plan: SavedExperiencePlan) => reorderExperienceStops(plan, "route-journey", ["stop-return", "stop-arrival", "stop-immersive"]);
function withoutReturn(plan: SavedExperiencePlan) {
  const next = structuredClone(plan), r = next.routes[0], i = r.stopIds.indexOf("stop-return");
  r.stopIds.splice(i, 1);
  r.zoneIds.splice(i, 1);
  return next;
}

describe("review stop threads join the visitor route sheet by stable stop id (#138 → #140)", () => {
  it("matches the thread's own take, follows a reorder, and drops a removed stop", async () => {
    const first = await saveTake(savedPreset(scene), "Walkthrough 1");
    await commentOn(["stop-immersive", "stop-return"]);

    // Own take: the archived number and zone are the sheet's row for that id.
    const own = await routeSheet(first);
    for (const t of await threads()) {
      expect(own.byStop.get(t.stop!.id)).toMatchObject({ stop: t.stop!.number, zoneId: t.stop!.zoneId });
      expect(own.byStop.get(t.stop!.id)!.source).toContain(`take ${first.number} "Walkthrough 1"`);
    }

    // Reordered latest take: the thread's latestNumber is the new sheet's row.
    const second = await saveTake(reordered(savedPreset(scene)), "Walkthrough 2");
    const sheet2 = await routeSheet(second);
    const after = await threads();
    expect(after.map((t) => [t.stop!.id, t.stop!.number, t.stop!.latestNumber, t.stop!.moved])).toEqual(
      expect.arrayContaining([["stop-immersive", 2, 3, true], ["stop-return", 3, 1, true]]),
    );
    for (const t of after) expect(sheet2.byStop.get(t.stop!.id)).toMatchObject({ stop: t.stop!.latestNumber, zoneId: t.stop!.zoneId });

    // Removed in the latest take: no sheet row, and the thread says so.
    const third = await saveTake(withoutReturn(reordered(savedPreset(scene))), "Walkthrough 3");
    const sheet3 = await routeSheet(third);
    const last = new Map((await threads()).map((t) => [t.stop!.id, t.stop!]));
    expect(last.get("stop-return")).toMatchObject({ removed: true, latestNumber: null });
    expect(sheet3.byStop.has("stop-return")).toBe(false);
    expect(sheet3.byStop.get("stop-immersive")).toMatchObject({ stop: last.get("stop-immersive")!.latestNumber });

    // The first take's sheet is unchanged by later takes: the archived context survives.
    const again = await routeSheet(first);
    expect([...again.byStop]).toEqual([...own.byStop]);
  });
});
