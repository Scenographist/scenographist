/**
 * #138: review comments on journey stops carry across revised takes by the
 * stable stop ids of #133's saved experience plan. Synthetic plan only.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { writeScene } from "../services/scene";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import type { Scene } from "../../shared/scene";
import { experienceOp, reorderExperienceStops, type SavedExperiencePlan } from "../../shared/lens/experience/saved";
import { savedPreset } from "../../tests/fixtures/experience/saved-preset";

let owner: TestUser, scene: Scene;

beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("owner@example.test");
  const p = await requestAs(owner, "/api/projects", json("POST", { title: "Synthetic", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(owner, `/api/projects/${projectId}/scenes`, json("POST", { title: "Hall" }))).json()) as Scene;
});

async function savePlan(plan: SavedExperiencePlan | null) {
  const { revision } = (await env.DB.prepare("SELECT revision FROM scenes WHERE id = ?").bind(scene.id).first<{ revision: number }>())!;
  const res = await writeScene(env, owner.id, scene.id, { baseRevision: revision, ops: [experienceOp(plan)] } as any, "test", "drawn");
  expect(res.status).toBe(200);
  const take = await requestAs(owner, `/api/scenes/${scene.id}/takes`, json("POST", {}));
  expect(take.status).toBe(201);
  return (await take.json()) as { id: string; name: string };
}
async function commentLink() {
  const res = await requestAs(owner, `/api/scenes/${scene.id}/review-links`, json("POST", { access: "comment" }));
  expect(res.status).toBe(201);
  return ((await res.json()) as { token: string }).token;
}
const stopComment = (stopId: string, extra: Record<string, unknown> = {}) =>
  json("POST", { authorName: "Ada", body: "Too dark at this stop", stopId, ...extra });
async function ownerThreads() {
  const res = await requestAs(owner, `/api/scenes/${scene.id}/review`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { threads: any[] }).threads;
}
/** The preset without its revisit of Entry: stop-return is gone. */
function withoutReturn(plan: SavedExperiencePlan) {
  const next = structuredClone(plan);
  const r = next.routes[0];
  const i = r.stopIds.indexOf("stop-return");
  r.stopIds.splice(i, 1);
  r.zoneIds.splice(i, 1);
  return next;
}

describe("stop comments (#138)", () => {
  it("anchors a comment to a stop and numbers it in the take", async () => {
    await savePlan(savedPreset(scene));
    const token = await commentLink();
    const res = await request(`/api/review/${token}/comments`, stopComment("stop-immersive"));
    expect(res.status).toBe(201);
    const [t] = (await ownerThreads());
    expect(t.stopId).toBe("stop-immersive");
    expect(t.objectId).toBeNull();
    expect(t.anchor).toBeNull();
    expect(t.stop).toMatchObject({
      id: "stop-immersive", routeId: "route-journey", routeName: "Visitor journey", number: 2,
      zoneId: "zone-immersive-exit", zoneName: "Immersive room / Exit", latestNumber: 2, removed: false, moved: false,
    });
  });

  it("follows a reordered stop into the latest take by id, keeping its number in its own take", async () => {
    const plan = savedPreset(scene);
    await savePlan(plan);
    const token = await commentLink();
    expect((await request(`/api/review/${token}/comments`, stopComment("stop-immersive"))).status).toBe(201);
    expect((await request(`/api/review/${token}/comments`, stopComment("stop-return", { body: "Exit sign" }))).status).toBe(201);
    // Revised take: the return visit to Entry now comes before the immersive room.
    await savePlan(reorderExperienceStops(plan, "route-journey", ["stop-arrival", "stop-return", "stop-immersive"]));
    const threads = await ownerThreads();
    const byStop = Object.fromEntries(threads.map((t) => [t.stopId, t.stop]));
    expect(byStop["stop-immersive"]).toMatchObject({ number: 2, latestNumber: 3, moved: true, removed: false, zoneName: "Immersive room / Exit" });
    // The revisit keeps its own zone (Entry), not the zone of the position it moved to.
    expect(byStop["stop-return"]).toMatchObject({ number: 3, latestNumber: 2, moved: true, zoneId: "zone-entry", zoneName: "Entry" });
    // The reviewer's link still shows the same carryover.
    const anon = (await (await request(`/api/review/${token}/comments`)).json()) as { threads: any[] };
    expect(anon.threads.find((t) => t.stopId === "stop-immersive").stop.latestNumber).toBe(3);
  });

  it("marks a removed stop and preserves its archived take context", async () => {
    const plan = savedPreset(scene);
    const first = await savePlan(plan);
    const token = await commentLink();
    expect((await request(`/api/review/${token}/comments`, stopComment("stop-return"))).status).toBe(201);
    await savePlan(withoutReturn(plan));
    const [t] = await ownerThreads();
    expect(t.takeName).toBe(first.name);
    expect(t.stop).toMatchObject({ id: "stop-return", number: 3, zoneName: "Entry", latestNumber: null, removed: true, moved: false });
    // Removing the whole plan in a later take also reads as removed, not as lost.
    await savePlan(null);
    const [again] = await ownerThreads();
    expect(again.stop).toMatchObject({ number: 3, removed: true, latestNumber: null });
  });

  it("refuses unknown stops and stops from another take, and keeps pins working", async () => {
    await savePlan(withoutReturn(savedPreset(scene)));
    const token = await commentLink();
    expect((await request(`/api/review/${token}/comments`, stopComment("stop-return"))).status).toBe(400);
    expect((await request(`/api/review/${token}/comments`, stopComment("stop-nowhere"))).status).toBe(400);
    expect((await request(`/api/review/${token}/comments`, json("POST", { authorName: "Ada", body: "No anchor" }))).status).toBe(400);
    // objectId without anchor is not a pin.
    expect((await request(`/api/review/${token}/comments`, stopComment("stop-arrival", { objectId: "x" }))).status).toBe(400);
    const ok = await request(`/api/review/${token}/comments`, stopComment("stop-arrival"));
    expect(ok.status).toBe(201);
    const { id, pinNumber } = (await ok.json()) as { id: string; pinNumber: number };
    expect(pinNumber).toBe(1);
    // Replies inherit the thread's stop rather than storing their own.
    expect((await request(`/api/review/${token}/comments`, json("POST", { authorName: "Bo", body: "Agreed", parentId: id, stopId: "stop-arrival" }))).status).toBe(201);
    const [t] = await ownerThreads();
    expect(t.replies).toHaveLength(1);
    const reply = await env.DB.prepare("SELECT stop_id FROM review_comments WHERE parent_id = ?").bind(id).first<{ stop_id: string | null }>();
    expect(reply!.stop_id).toBeNull();
  });

  it("gives legacy pins and takes without a plan no stop", async () => {
    await savePlan(null);
    const token = await commentLink();
    expect((await request(`/api/review/${token}/comments`, stopComment("stop-arrival"))).status).toBe(400);
    expect(await ownerThreads()).toEqual([]);
  });
});
