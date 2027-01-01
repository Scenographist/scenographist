import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { json, requestAs, resetDatabase } from "./helpers";
import app from "../index";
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
    expect(rows[0]).toMatchObject({ stage: "blockout", objectCount: 1, revision: a.scene.revision + 1 });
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
  it("gives the newest scene its objects' plan outlines, and no other scene", async () => {
    const a = await sceneFor("dash-plan@example.test", "stage", { width: 12, depth: 8, height: 6 });
    expect((await summary(a.user))[0].plan).toEqual([]);
    expect((await ops(a.user, a.scene, [
      { type: "add", object: input("small", { size: { width: 1, depth: 1, height: 1 }, position: { x: -3, y: 0.5, z: 2 } }) },
      { type: "add", object: input("turned", { size: { width: 4, depth: 2, height: 1 }, position: { x: 1, y: 0.5, z: 0 }, rotation: { x: 0, y: 90, z: 0 } }) },
      { type: "add", object: input("hidden", { visible: false, position: { x: -5, y: 0.5, z: -3 } }) },
    ])).status).toBe(200);
    const [row] = await summary(a.user);
    expect(row.objectCount).toBe(3);
    expect(row.plan).toHaveLength(2);
    const span = (points: [number, number][], axis: 0 | 1) => { const v = points.map((p) => p[axis]); return [Math.min(...v), Math.max(...v)]; };
    // Largest first; a quarter turn swaps its width and depth.
    expect([span(row.plan![0], 0), span(row.plan![0], 1)]).toEqual([[0, 2], [-2, 2]]);
    expect([span(row.plan![1], 0), span(row.plan![1], 1)]).toEqual([[-3.5, -2.5], [1.5, 2.5]]);
    const second = await requestAs(a.user, `/api/projects/${a.scene.projectId}/scenes`, json("POST", { title: "Newer" }));
    expect(second.status).toBe(201);
    const rows = await summary(a.user);
    expect(rows.filter((r) => r.plan)).toHaveLength(1);
    expect(rows[0].plan).toBeDefined();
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
    expect(body.reviews).toEqual({ count: 0, truncated: false, scenes: [] });
    expect(body.comments).toEqual({ count: 0, truncated: false, scenes: [] });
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
    expect(needs.reviews).toEqual({ count: 1, truncated: false, scenes: [{ sceneId: a.scene.id, title: "Lens scene", count: 1 }] });
    expect(needs.comments).toEqual({ count: 1, truncated: false, scenes: [{ sceneId: a.scene.id, title: "Lens scene", count: 1 }] });
    const cards = await summary(a.user);
    expect(cards.find((s) => s.id === a.scene.id)).toMatchObject({ latestReview: "changes_requested", handoffFormats: ["stage"] });
    expect(cards.find((s) => s.id === second.id)).toMatchObject({ latestReview: "none", handoffFormats: [] });
  });
  // #163 fixture: one owner with a failed job, a review awaiting decision and
  // an approved review; a second owner with their own items.
  it("itemises needs-you for the caller only, with counts equal to item totals by kind", async () => {
    const a = await sceneFor("dash-items-a@example.test", "stage");
    const b = await sceneFor("dash-items-b@example.test", "stage");
    const newScene = async (title: string) =>
      (await (await requestAs(a.user, `/api/projects/${a.projectId}/scenes`, json("POST", { title }))).json()) as Scene;
    const pending = await newScene("Pending review");
    const approved = await newScene("Approved review");
    const takeOf = async (scene: string) =>
      (await env.DB.prepare("SELECT id FROM takes WHERE scene_id = ?").bind(scene).first<{ id: string }>())!.id;
    const link = async (id: string, scene: string, user: string) =>
      insertRow("review_links", {
        id, user_id: user, scene_id: scene, take_id: await takeOf(scene), take_name: "Take 1", scene_revision: "1",
        token_hash: `hash-${id}`, access: "comment", expires_at: null, revoked_at: null, created_at: "2026-12-03 09:00:00",
      });
    await insertJobRow({ id: "fa", userId: a.user.id, sceneId: a.scene.id, status: "failed", error: "Provider timed out", createdAt: "2026-12-01T08:00:00.000Z" });
    await link("la", pending.id, a.user.id);
    await link("lb", approved.id, a.user.id);
    await insertRow("review_decisions", { id: "da", link_id: "lb", user_id: a.user.id, scene_id: approved.id, decision: "approved", note: "Ship it", reviewer_name: "Ada", created_at: "2026-12-04 10:00:00" });
    // The second owner's items.
    await insertJobRow({ id: "fb", userId: b.user.id, sceneId: b.scene.id, status: "failed", error: "Theirs" });
    await link("lc", b.scene.id, b.user.id);
    await insertRow("review_comments", { id: "cb", link_id: "lc", user_id: b.user.id, scene_id: b.scene.id, author_name: "Eve", body: "Theirs", parent_id: null, resolved_at: null });

    const needs = (await (await requestAs(a.user, "/api/dashboard/needs-you")).json()) as NeedsYou;
    expect(needs.items).toEqual([
      { id: "decision:da", kind: "decision", text: "Ada approved · Ship it", sceneId: approved.id, sceneTitle: "Approved review", at: "2026-12-04T10:00:00Z", target: "studio", href: `/studio/${approved.id}` },
      { id: "review:la", kind: "review", text: "Take 1 is awaiting a decision", sceneId: pending.id, sceneTitle: "Pending review", at: "2026-12-03T09:00:00Z", target: "review", href: `/studio/${pending.id}?review=1` },
      { id: "job:fa", kind: "failed_job", text: "Job failed · Provider timed out", sceneId: a.scene.id, sceneTitle: "Lens scene", at: "2026-12-01T08:00:00.000Z", target: "queue", href: "/queue?status=failed" },
    ]);
    const byKind = (kind: string) => needs.items!.filter((i) => i.kind === kind).length;
    expect(needs.failedJobs.count).toBe(byKind("failed_job"));
    expect(needs.reviews!.count).toBe(byKind("review"));
    expect(needs.comments!.count).toBe(byKind("comment"));
    expect(needs.decisions!.count).toBe(byKind("decision"));
    expect(needs.decisions).toEqual({ count: 1, truncated: false, scenes: [{ sceneId: approved.id, title: "Approved review", count: 1 }] });

    const theirs = (await (await requestAs(b.user, "/api/dashboard/needs-you")).json()) as NeedsYou;
    expect(theirs.items!.map((i) => i.id).sort()).toEqual(["comment:cb", "job:fb", "review:lc"]);
    expect(theirs.items!.every((i) => i.sceneId === b.scene.id)).toBe(true);

    const cards = await summary(a.user);
    expect(cards.find((s) => s.id === pending.id)!.review).toEqual({ state: "in_review", decision: null, decidedBy: null, decidedAt: null, note: null, openPins: 0, outOfDatePins: 0 });
    expect(cards.find((s) => s.id === approved.id)!.review).toEqual({ state: "decided", decision: "approved", decidedBy: "Ada", decidedAt: "2026-12-04T10:00:00Z", note: "Ship it", openPins: 0, outOfDatePins: 0 });
    expect(cards.find((s) => s.id === a.scene.id)!.review).toMatchObject({ state: "no_link" });
    expect(cards.find((s) => s.id === approved.id)!.latestReview).toBe("approved");
  });
  it("leaves owner-cancelled legacy jobs (failed, 'Cancelled') out of Needs you", async () => {
    const a = await sceneFor("dash-cancelled@example.test", "stage");
    await insertJobRow({ id: "x1", userId: a.user.id, sceneId: a.scene.id, status: "failed", error: "Cancelled" });
    await insertJobRow({ id: "x2", userId: a.user.id, sceneId: a.scene.id, status: "failed", error: "Provider timed out" });
    const needs = (await (await requestAs(a.user, "/api/dashboard/needs-you")).json()) as NeedsYou;
    expect(needs.failedJobs.count).toBe(1);
    expect(needs.items!.filter((i) => i.kind === "failed_job").map((i) => i.id)).toEqual(["job:x2"]);
  });
  it("keeps the failed-job count equal to its items when a job fails mid-request", async () => {
    const a = await sceneFor("dash-items-race@example.test", "stage");
    await insertJobRow({ id: "r1", userId: a.user.id, sceneId: a.scene.id, status: "failed", error: "First" });
    await insertJobRow({ id: "r2", userId: a.user.id, sceneId: a.scene.id, status: "running" });
    // Stand in for the queue consumer: right after the request first reads the
    // failed jobs, job r2 is marked failed, before any later read can run.
    let flipped = false;
    const DB = new Proxy(env.DB, {
      get(target, prop) {
        if (prop !== "prepare") return Reflect.get(target, prop, target);
        return (sql: string) => {
          const stmt = target.prepare(sql);
          if (!/FROM generation_jobs j/.test(sql) || !sql.includes("status IN ('failed','interrupted')")) return stmt;
          return new Proxy(stmt, {
            get(st, p) {
              if (p !== "bind") return Reflect.get(st, p, st);
              return (...args: unknown[]) => {
                const bound = st.bind(...args);
                const read = async <T,>(run: () => Promise<T>) => {
                  const out = await run();
                  if (!flipped) {
                    flipped = true;
                    await target.prepare("UPDATE generation_jobs SET status='failed' WHERE id='r2'").run();
                  }
                  return out;
                };
                return new Proxy(bound, {
                  get(b, q) {
                    if (q === "all") return () => read(() => b.all());
                    if (q === "first") return () => read(() => b.first());
                    return Reflect.get(b, q, b);
                  },
                });
              };
            },
          });
        };
      },
    });
    const res = await app.fetch(
      new Request("https://example.com/api/dashboard/needs-you", { headers: { Cookie: a.user.cookie, "cf-connecting-ip": "203.0.113.7" } }),
      { ...env, DB },
    );
    const needs = (await res.json()) as NeedsYou;
    expect(flipped).toBe(true);
    const items = needs.items!.filter((i) => i.kind === "failed_job");
    expect(needs.failedJobs.count).toBe(items.length);
    expect(needs.failedJobs.scenes.reduce((n, s) => n + s.count, 0)).toBe(items.length);
  });
  it("caps each kind's items at the newest 50 while its count and per-scene counts stay exact", async () => {
    const a = await sceneFor("dash-cap-a@example.test", "stage");
    const other = (await (await requestAs(a.user, `/api/projects/${a.projectId}/scenes`, json("POST", { title: "Older scene" }))).json()) as Scene;
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString();
    // 3 oldest jobs on another scene, then 52 newer ones: 55 in all.
    for (let i = 0; i < 3; i++)
      await insertJobRow({ id: `old${i}`, userId: a.user.id, sceneId: other.id, status: "failed", createdAt: at(i) });
    for (let i = 0; i < 52; i++)
      await insertJobRow({ id: `new${String(i).padStart(2, "0")}`, userId: a.user.id, sceneId: a.scene.id, status: "failed", createdAt: at(10 + i) });
    // 51 open comments with long bodies: one over the cap.
    const take = (await env.DB.prepare("SELECT id FROM takes WHERE scene_id = ?").bind(a.scene.id).first<{ id: string }>())!.id;
    await insertRow("review_links", { id: "cap-l", user_id: a.user.id, scene_id: a.scene.id, take_id: take, take_name: "Take 1", scene_revision: "1", token_hash: "h-cap", access: "comment" });
    for (let i = 0; i < 51; i++)
      await insertRow("review_comments", { id: `cc${String(i).padStart(2, "0")}`, link_id: "cap-l", user_id: a.user.id, scene_id: a.scene.id, author_name: "Ada", body: "x".repeat(5000), parent_id: null, resolved_at: null, created_at: at(i) });

    const needs = (await (await requestAs(a.user, "/api/dashboard/needs-you")).json()) as NeedsYou;
    expect(needs.itemLimit).toBe(50);
    const jobs = needs.items!.filter((i) => i.kind === "failed_job");
    expect(needs.failedJobs.count).toBe(55);
    expect(needs.failedJobs.truncated).toBe(true);
    expect(jobs).toHaveLength(50);
    // The newest 50, newest first: none of the three oldest.
    expect(jobs[0]).toMatchObject({ id: "job:new51", text: "Job failed", href: "/queue?status=failed" });
    expect(jobs.some((j) => j.id.startsWith("job:old"))).toBe(false);
    expect(jobs.at(-1)!.id).toBe("job:new02");
    // A scene whose items all fall past the cap still has its exact count.
    expect(needs.failedJobs.scenes).toEqual([
      { sceneId: a.scene.id, title: "Lens scene", count: 52 },
      { sceneId: other.id, title: "Older scene", count: 3 },
    ]);
    const comments = needs.items!.filter((i) => i.kind === "comment");
    expect(needs.comments).toMatchObject({ count: 51, truncated: true, scenes: [{ sceneId: a.scene.id, count: 51 }] });
    expect(comments).toHaveLength(50);
    expect(comments.some((c) => c.id === "comment:cc00")).toBe(false);
    expect(comments.every((c) => c.text.length === 140 && c.text.endsWith("…"))).toBe(true);
    expect(needs.reviews).toMatchObject({ count: 1, truncated: false });

    // Exactly 50 of a kind is not truncated, and the count equals the items.
    await env.DB.prepare("UPDATE review_comments SET resolved_at='2026-12-02 00:00:00' WHERE id='cc00'").run();
    const at50 = (await (await requestAs(a.user, "/api/dashboard/needs-you")).json()) as NeedsYou;
    expect(at50.comments).toMatchObject({ count: 50, truncated: false });
    expect(at50.items!.filter((i) => i.kind === "comment")).toHaveLength(50);
  });
  it("drops a decision from needs-you once a newer take answers it, or the approved scene is handed off", async () => {
    const a = await sceneFor("dash-items-c@example.test", "stage");
    const take = (await env.DB.prepare("SELECT id FROM takes WHERE scene_id = ?").bind(a.scene.id).first<{ id: string }>())!.id;
    await insertRow("review_links", { id: "l1", user_id: a.user.id, scene_id: a.scene.id, take_id: take, take_name: "Take 1", scene_revision: "1", token_hash: "h-l1", access: "comment" });
    await insertRow("review_decisions", { id: "d1", link_id: "l1", user_id: a.user.id, scene_id: a.scene.id, decision: "changes_requested", note: "Lower it", reviewer_name: "Ada" });
    const needs = async () => (await (await requestAs(a.user, "/api/dashboard/needs-you")).json()) as NeedsYou;
    expect((await needs()).items).toMatchObject([{ kind: "decision", text: "Ada requested changes · Lower it", target: "review", href: `/studio/${a.scene.id}?review=1` }]);
    await insertRow("takes", { id: "t2", scene_id: a.scene.id, user_id: a.user.id, number: "2", name: "Take 2", summary: "", snapshot: JSON.stringify({ objects: [] }), scene_revision: "1", created_at: new Date().toISOString() });
    expect((await needs()).items).toEqual([]);
    expect((await needs()).decisions).toEqual({ count: 0, truncated: false, scenes: [] });
    await insertRow("review_links", { id: "l2", user_id: a.user.id, scene_id: a.scene.id, take_id: "t2", take_name: "Take 2", scene_revision: "1", token_hash: "h-l2", access: "comment" });
    await insertRow("review_decisions", { id: "d2", link_id: "l2", user_id: a.user.id, scene_id: a.scene.id, decision: "approved", reviewer_name: "Ada", created_at: "2099-01-01 00:00:00" });
    expect((await needs()).items).toMatchObject([{ id: "decision:d2", target: "studio" }]);
    await env.DB.prepare("UPDATE scenes SET stage='handed_off' WHERE id=?").bind(a.scene.id).run();
    expect((await needs()).items).toEqual([]);
  });
  it("counts open and out-of-date pins on the scene card", async () => {
    const a = await sceneFor("dash-items-d@example.test", "stage");
    const snap = (objects: ReturnType<typeof obj>[]) => JSON.stringify({ ...a.scene, objects });
    const take = (id: string, n: number, objects: ReturnType<typeof obj>[]) =>
      insertRow("takes", { id, scene_id: a.scene.id, user_id: a.user.id, number: String(n), name: `Take ${n}`, summary: "", snapshot: snap(objects), scene_revision: "1", created_at: new Date().toISOString() });
    await take("p2", 2, [obj("a"), obj("b")]);
    await take("p3", 3, [obj("a", { position: { x: 3, y: 0.5, z: 0 } }), obj("b")]);
    await insertRow("review_links", { id: "pl", user_id: a.user.id, scene_id: a.scene.id, take_id: "p2", take_name: "Take 2", scene_revision: "1", token_hash: "h-pl", access: "comment" });
    const pin = (id: string, objectId: string | null, resolved: string | null = null) =>
      insertRow("review_comments", { id, link_id: "pl", user_id: a.user.id, scene_id: a.scene.id, object_id: objectId, author_name: "Ada", body: "Pin", parent_id: null, resolved_at: resolved });
    await pin("pa", "a");
    await pin("pb", "b");
    await pin("pn", null);
    await pin("pr", "a", "2026-12-01 00:00:00");
    const card = (await summary(a.user)).find((s) => s.id === a.scene.id)!;
    expect(card.review).toMatchObject({ state: "in_review", openPins: 3, outOfDatePins: 1 });
    // The card status reads no comment bodies and no whole take snapshots.
    const seen: string[] = [];
    const DB = new Proxy(env.DB, {
      get(target, prop) {
        if (prop !== "prepare") return Reflect.get(target, prop, target);
        return (sql: string) => (seen.push(sql), target.prepare(sql));
      },
    });
    const res = await app.fetch(
      new Request("https://example.com/api/dashboard/scenes", { headers: { Cookie: a.user.cookie, "cf-connecting-ip": "203.0.113.7" } }),
      { ...env, DB },
    );
    expect(((await res.json()) as DashboardScene[]).find((s) => s.id === a.scene.id)!.review).toMatchObject({ openPins: 3, outOfDatePins: 1 });
    const comments = seen.filter((s) => s.includes("review_comments c"));
    expect(comments.length).toBeGreaterThan(0);
    for (const sql of comments) expect(sql).not.toMatch(/c\.\*|c\.body/);
    // Snapshots are only walked in SQL for the pinned objects, never returned.
    for (const sql of seen) expect(sql.replace(/json_each\(t\.snapshot, '\$\.objects'\)/g, "")).not.toMatch(/snapshot/);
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
  it("usage tells objects in the scene from generated ones, and a known zero from an unrecorded cost (#841)", async () => {
    const a = await sceneFor("dash-841@example.test", "stage");
    const make = async (title: string, objects: ReturnType<typeof obj>[] = []) => {
      const scene = (await (await requestAs(a.user, `/api/projects/${a.projectId}/scenes`, json("POST", { title }))).json()) as Scene;
      await env.DB.prepare("UPDATE scenes SET graph=json_set(graph,'$.objects',json(?)) WHERE id=?").bind(JSON.stringify(objects), scene.id).run();
      return scene.id;
    };
    const four = ["a", "b", "c", "d"].map((id) => obj(id));
    const empty = await make("Empty"), blockout = await make("Blockout", four), generated = await make("Generated", four),
      stopped = await make("Stopped", four), missing = await make("Missing", four);
    const job = (id: string, sceneId: string, more: object) => insertJobRow({ id, userId: a.user.id, sceneId, ...more });
    await job("g1", generated, { objectId: "a", status: "succeeded", cost: 2 });
    await job("g2", generated, { objectId: "a", status: "succeeded", cost: 2 });
    await job("g3", generated, { kind: "world", status: "succeeded", cost: 13 });
    await job("s1", stopped, { objectId: "a", status: "failed", cost: 2 });
    await job("s2", stopped, { objectId: "b", status: "cancelled", cost: 3 });
    await job("m1", missing, { objectId: "a", status: "succeeded", cost: null });
    const usage = (await (await requestAs(a.user, "/api/usage/scenes")).json()) as UsageResponse;
    const cards = (await (await requestAs(a.user, "/api/dashboard/scenes")).json()) as DashboardScene[];
    const row = (id: string) => usage.rows.find((r) => r.sceneId === id)!;
    expect(row(empty)).toMatchObject({ sceneObjects: 0, generatedObjects: 0, generatedWorlds: 0, jobs: 0, unpricedJobs: 0, credits: null });
    expect(row(blockout)).toMatchObject({ sceneObjects: 4, generatedObjects: 0, generatedWorlds: 0, jobs: 0, credits: null });
    expect(row(generated)).toMatchObject({ sceneObjects: 4, generatedObjects: 1, generatedWorlds: 1, jobs: 3, unpricedJobs: 0, credits: 17 });
    expect(row(stopped)).toMatchObject({ sceneObjects: 4, generatedObjects: 0, jobs: 2, credits: 5 });
    expect(row(missing)).toMatchObject({ generatedObjects: 1, jobs: 1, unpricedJobs: 1, credits: null });
    // The same metric agrees on the card.
    for (const id of [empty, blockout, generated, stopped, missing]) expect(row(id).sceneObjects).toBe(cards.find((c) => c.id === id)!.objectCount);
  });
});
