import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { json, requestAs, resetDatabase } from "./helpers";
import { input, ops, sceneFor } from "./lens-helpers";
import { ensureDressColumns, insertJobRow } from "./fixtures/dress-columns";
import { deriveStage } from "../services/stage";
import type { DashboardScene, NeedsYou, UsageResponse } from "../../shared/schema";
import type { Scene } from "../../shared/scene";
import { obj } from "./lens-helpers";

const base: Pick<Scene, "objects" | "settings"> = { objects: [], settings: {} };
async function insertRow(table: string, row: Record<string, string | null>) {
  const keys = Object.keys(row);
  await env.DB.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`)
    .bind(...keys.map((k) => row[k]))
    .run();
}

describe("stage derivation", () => {
  it("derives each of the five stages", () => {
    expect(deriveStage(base, { handedOff: false })).toBe("brief");
    expect(deriveStage({ ...base, objects: [obj("a")] }, { handedOff: false })).toBe("blockout");
    expect(deriveStage({ ...base, objects: [obj("a", { asset: "users/u/models/j.glb" })] }, { handedOff: false })).toBe("dressed");
    expect(deriveStage({ ...base, objects: [obj("a"), obj("f", { kind: "fixture", group: "lights" })] }, { handedOff: false })).toBe("lit");
    expect(deriveStage({ ...base, objects: [obj("a")] }, { handedOff: true })).toBe("handed_off");
  });
  it("Lit: a light, fixture or sun setting; without one the scene is not lit", () => {
    const sun = { latitude: 0, longitude: 0, utcOffset: 0, date: "2026-06-21", time: "12:00", label: "" };
    expect(deriveStage({ objects: [obj("a")], settings: { "lens-arch": { sun } } }, { handedOff: false })).toBe("lit");
    expect(deriveStage({ objects: [obj("a")], settings: { "lens-arch": { sun: null } } }, { handedOff: false })).toBe("blockout");
    expect(deriveStage({ objects: [obj("l", { group: "lights" })], settings: {} }, { handedOff: false })).toBe("lit");
    // A bare lighting bar is rigging, not a light.
    expect(deriveStage({ objects: [obj("b", { kind: "lighting_position", group: "lights" })], settings: {} }, { handedOff: false })).toBe("blockout");
  });
});

describe("dashboard routes", () => {
  beforeEach(async () => {
    await resetDatabase();
    await ensureDressColumns();
  });
  const summary = async (user: Parameters<typeof requestAs>[0]) =>
    (await (await requestAs(user, "/api/dashboard/scenes")).json()) as DashboardScene[];

  it("returns only the caller's scenes with stage, footprint and counts, stage moving with edits", async () => {
    const a = await sceneFor("dash-a@example.test", "stage", { width: 12.34, depth: 8, height: 6 });
    const b = await sceneFor("dash-b@example.test", "film");
    let rows = await summary(a.user);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: a.scene.id, discipline: "stage", stage: "brief", objectCount: 0, latestTake: "Take 1", latestReview: "none", handoffFormats: [] });
    expect(rows[0].footprint.width).toBeCloseTo(12.34, 9);
    expect((await ops(a.user, a.scene, [{ type: "add", object: input("box") }])).status).toBe(200);
    rows = await summary(a.user);
    expect(rows[0]).toMatchObject({ stage: "blockout", objectCount: 1 });
    expect((await ops(a.user, a.scene, [
      { type: "add", object: input("lx", { kind: "lighting_position", group: "lights", params: { type: "bar", label: "LX1", length: 4, height: 6 }, size: { width: 4, depth: 0.1, height: 0.1 }, position: { x: 0, y: 6, z: 0 } }) },
      { type: "add", object: input("f", { kind: "fixture", group: "lights", params: { type: "profile", mode: "1ch", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "", positionId: "lx", offset: 1, focus: { x: 0, y: 0, z: 0 }, beamAngle: 20 } }) },
    ], a.scene.revision + 1)).status).toBe(200);
    expect((await summary(a.user))[0].stage).toBe("lit");
    // Deleting the only light moves the stage back.
    expect((await ops(a.user, a.scene, [{ type: "remove", id: "f" }], a.scene.revision + 2)).status).toBe(200);
    expect((await summary(a.user))[0].stage).toBe("blockout");
    expect((await summary(b.user)).map((s) => s.id)).toEqual([b.scene.id]);
  });
  it("no route lets a client set the stage", async () => {
    const a = await sceneFor("dash-c@example.test", "stage");
    const put = await requestAs(a.user, `/api/scenes/${a.scene.id}`, json("PUT", { baseRevision: a.scene.revision, objects: [], stage: "lit" }));
    expect(put.status).toBe(400);
    const post = await requestAs(a.user, `/api/scenes/${a.scene.id}/ops`, json("POST", { baseRevision: a.scene.revision, ops: [{ type: "set scene setting", key: "stage", value: "lit" }] }));
    expect(post.status).toBe(400);
    const row = await env.DB.prepare("SELECT stage FROM scenes WHERE id=?").bind(a.scene.id).first<{ stage: string }>();
    expect(row!.stage).toBe("brief");
  });
  it("needs-you counts the caller's failed jobs by scene, with no reviews or comments yet", async () => {
    const a = await sceneFor("dash-d@example.test", "stage");
    const b = await sceneFor("dash-e@example.test", "stage");
    await insertJobRow({ id: "j1", userId: a.user.id, sceneId: a.scene.id, status: "failed", error: "Provider timed out" });
    await insertJobRow({ id: "j2", userId: a.user.id, sceneId: a.scene.id, status: "failed" });
    await insertJobRow({ id: "j3", userId: a.user.id, sceneId: a.scene.id, status: "failed", supersededBy: "j4" });
    await insertJobRow({ id: "j4", userId: a.user.id, sceneId: a.scene.id, status: "succeeded" });
    await insertJobRow({ id: "j5", userId: b.user.id, sceneId: b.scene.id, status: "failed" });
    const body = (await (await requestAs(a.user, "/api/dashboard/needs-you")).json()) as NeedsYou;
    // #19's tables always exist now: zero, not "unavailable".
    expect(body.reviews).toEqual({ count: 0, scenes: [] });
    expect(body.comments).toEqual({ count: 0, scenes: [] });
    expect(body.failedJobs.count).toBe(2);
    expect(body.failedJobs.scenes).toEqual([{ sceneId: a.scene.id, title: "Lens scene", count: 2 }]);
  });
  it("reads #19 reviews and comments and #20 formats", async () => {
    const a = await sceneFor("dash-h@example.test", "stage");
    const b = await sceneFor("dash-i@example.test", "stage");
    const second = (await (await requestAs(a.user, `/api/projects/${a.projectId}/scenes`, json("POST", { title: "No links" }))).json()) as Scene;
    const future = new Date(Date.now() + 86_400_000).toISOString(),
      past = new Date(Date.now() - 86_400_000).toISOString();
    const takeOf = async (scene: string) =>
      (await env.DB.prepare("SELECT id FROM takes WHERE scene_id = ?").bind(scene).first<{ id: string }>())!.id;
    const link = async (id: string, scene: string, user: string, extra: Record<string, string | null> = {}) =>
      insertRow("review_links", {
        id,
        user_id: user,
        scene_id: scene,
        take_id: await takeOf(scene),
        take_name: "Take 1",
        scene_revision: "1",
        token_hash: `hash-${id}`,
        access: "comment",
        expires_at: null,
        revoked_at: null,
        ...extra,
      });
    await link("open", a.scene.id, a.user.id, { expires_at: future });
    await link("decided", a.scene.id, a.user.id);
    await link("expired", a.scene.id, a.user.id, { expires_at: past });
    await link("revoked", a.scene.id, a.user.id, { revoked_at: past });
    await link("theirs", b.scene.id, b.user.id);
    await insertRow("review_decisions", { id: "d1", link_id: "decided", user_id: a.user.id, scene_id: a.scene.id, decision: "approved", reviewer_name: "Ada", created_at: "2026-12-01 10:00:00" });
    await insertRow("review_decisions", { id: "d2", link_id: "decided", user_id: a.user.id, scene_id: a.scene.id, decision: "changes_requested", note: "Lower it", reviewer_name: "Ada", created_at: "2026-12-02 10:00:00" });
    await insertRow("review_comments", { id: "c1", link_id: "open", user_id: a.user.id, scene_id: a.scene.id, author_name: "Ada", body: "Pin", parent_id: null, resolved_at: null });
    await insertRow("review_comments", { id: "c2", link_id: "open", user_id: a.user.id, scene_id: a.scene.id, author_name: "Bo", body: "Reply", parent_id: "c1", resolved_at: null });
    await insertRow("review_comments", { id: "c3", link_id: "open", user_id: a.user.id, scene_id: a.scene.id, author_name: "Ada", body: "Pin", parent_id: null, resolved_at: past });
    await insertRow("review_comments", { id: "c4", link_id: "theirs", user_id: b.user.id, scene_id: b.scene.id, author_name: "Ada", body: "Pin", parent_id: null, resolved_at: null });
    await insertRow("export_packages", { id: "p1", user_id: a.user.id, scene_id: a.scene.id, kind: "stage", status: "succeeded", snapshot: "{}", r2_prefix: "exports/p1/" });
    await insertRow("export_packages", { id: "p2", user_id: a.user.id, scene_id: a.scene.id, kind: "engine", status: "failed", snapshot: "{}", r2_prefix: "exports/p2/" });

    const needs = (await (await requestAs(a.user, "/api/dashboard/needs-you")).json()) as NeedsYou;
    expect(needs.reviews).toEqual({ count: 1, scenes: [{ sceneId: a.scene.id, title: "Lens scene", count: 1 }] });
    expect(needs.comments).toEqual({ count: 1, scenes: [{ sceneId: a.scene.id, title: "Lens scene", count: 1 }] });
    const cards = await summary(a.user);
    expect(cards.find((s) => s.id === a.scene.id)).toMatchObject({ latestReview: "changes_requested", handoffFormats: ["stage"] });
    expect(cards.find((s) => s.id === second.id)).toMatchObject({ latestReview: "none", handoffFormats: [] });
  });
  it("usage sums cost_credits per scene, counts objects and worlds, and leaves unpriced scenes empty", async () => {
    const a = await sceneFor("dash-f@example.test", "stage");
    const second = await requestAs(a.user, `/api/projects/${a.projectId}/scenes`, json("POST", { title: "Unpriced" }));
    const unpriced = (await second.json()) as Scene;
    const b = await sceneFor("dash-g@example.test", "stage");
    await insertJobRow({ id: "u1", userId: a.user.id, sceneId: a.scene.id, cost: 4 });
    await insertJobRow({ id: "u2", userId: a.user.id, sceneId: a.scene.id, cost: 6.5 });
    await insertJobRow({ id: "u3", userId: a.user.id, sceneId: a.scene.id, kind: "world", cost: 10 });
    await insertJobRow({ id: "u4", userId: a.user.id, sceneId: unpriced.id, cost: null });
    await insertJobRow({ id: "u5", userId: b.user.id, sceneId: b.scene.id, cost: 99 });
    const body = (await (await requestAs(a.user, "/api/usage/scenes")).json()) as UsageResponse;
    expect(body.available).toBe(true);
    const row = body.rows.find((r) => r.sceneId === a.scene.id)!;
    expect(row).toMatchObject({ credits: 20.5, objects: 2, worlds: 1 });
    expect(body.rows.find((r) => r.sceneId === unpriced.id)).toMatchObject({ credits: null, objects: 1, worlds: 0 });
    expect(body.rows.some((r) => r.sceneId === b.scene.id)).toBe(false);
  });
});
