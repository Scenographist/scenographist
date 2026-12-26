/**
 * The signed-in owner's side of a review: replies (#1090), comments on a take
 * (#1091) and what reaches an open Studio (#1094). Synthetic data only.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLAYBACK_SETTINGS_KEY } from "../../shared/playback/score";
import { seconds } from "../../shared/playback/ticks";
import { threeRoomScore } from "../../tests/fixtures/playback/three-room";
import { addTo, api, change, keyed, reviewFixture, listen, studio, type ReviewFixture } from "./review-fixture";
import { json, request, requestAs } from "./helpers";
import { tellOwners } from "../services/scene";
import { listTakes } from "../services/takes";

let f: ReviewFixture;
beforeEach(async () => { f = await reviewFixture(); });

const threadsOf = async (token: string) => (await (await request(`/api/review/${token}/comments`)).json() as any).threads;

describe("the owner answers a reviewer (#1090)", () => {
  const act = (threadId: string, action: string, body: unknown = {}, key?: string, user = f.owner, sceneId = f.scene.id) =>
    requestAs(user, `/api/scenes/${sceneId}/review/threads/${threadId}/${action}`, keyed(body, key));

  it("shows the reply at once on an open review page, marked as the owner's, with no account detail", async () => {
    const { token } = await f.link();
    const { id } = await f.comment(token);
    const page = await listen(token, "Ada");
    expect(await page.next()).toMatchObject({ type: "presence-state" });
    try {
      const res = await act(id, "replies", { body: "Lowered it by 200 mm" });
      expect(res.status).toBe(201);
      const seen = await page.next();
      expect(seen).toMatchObject({
        type: "comments",
        threads: [{ id, byOwner: false, replies: [{ byOwner: true, authorName: "Owner", body: "Lowered it by 200 mm" }] }],
      });
      expect(JSON.stringify(seen)).not.toContain(f.owner.id);
      expect(JSON.stringify(seen)).not.toContain(f.owner.email);
    } finally { page.ws.close(1000); }
    // The owner reads the same thread, with the same mark.
    const mine = await api(f.owner, `/api/scenes/${f.scene.id}/review`);
    expect(mine.threads).toMatchObject([{ id, replies: [{ byOwner: true }] }]);
  });

  it("does not mark a reviewer who types the name Owner", async () => {
    const { token } = await f.link();
    await f.comment(token, { authorName: "Owner" });
    expect(await threadsOf(token)).toMatchObject([{ authorName: "Owner", byOwner: false }]);
  });

  it("resolves and reopens for everyone on the link", async () => {
    const { token } = await f.link();
    const { id } = await f.comment(token);
    const page = await listen(token, "Ada");
    await page.next();
    try {
      expect((await act(id, "resolve")).status).toBe(200);
      const first = (await page.next()).threads[0].resolvedAt;
      expect(first).toBeTruthy();
      expect((await act(id, "resolve")).status).toBe(200);
      expect((await page.next()).threads[0].resolvedAt).toBe(first);
      expect((await act(id, "reopen")).status).toBe(200);
      expect((await page.next()).threads[0].resolvedAt).toBeNull();
    } finally { page.ws.close(1000); }
  });

  it("answers 404 to another account, for an unknown thread, a reply's id and another scene, and stores nothing", async () => {
    const { token } = await f.link();
    const { id } = await f.comment(token);
    const reply = await (await act(id, "replies", { body: "One" })).json() as { id: string };
    for (const action of ["replies", "resolve", "reopen"]) {
      const body = action === "replies" ? { body: "Two" } : {};
      expect((await act(id, action, body, undefined, f.other)).status, action).toBe(404);
      expect((await act("cmt-none", action, body)).status, action).toBe(404);
      expect((await act(reply.id, action, body)).status, action).toBe(404);
      expect((await act(id, action, body, undefined, f.owner, (await addTo(f.owner)).id)).status, action).toBe(404);
      expect((await request(`/api/scenes/${f.scene.id}/review/threads/${id}/${action}`, json("POST", body))).status, action).toBe(401);
    }
    expect(await threadsOf(token)).toMatchObject([{ resolvedAt: null, replies: [{ id: reply.id }] }]);
  });

  it("posts once for a repeated key, and refuses the key for other words", async () => {
    const { token } = await f.link();
    const { id } = await f.comment(token);
    const first = await act(id, "replies", { body: "Done" }, "owner-reply-1");
    const again = await act(id, "replies", { body: "Done" }, "owner-reply-1");
    expect([first.status, again.status]).toEqual([201, 200]);
    const a = await first.json() as any, b = await again.json() as any;
    expect(b).toMatchObject({ id: a.id, replayed: true });
    expect((await act(id, "replies", { body: "Other" }, "owner-reply-1")).status).toBe(409);
    expect((await act(id, "replies", { body: "Done" }, "bad key")).status).toBe(400);
    const both = await Promise.all([1, 2].map(() => act(id, "replies", { body: "Twice" }, "owner-reply-2")));
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect((await threadsOf(token))[0].replies.map((r: any) => r.body)).toEqual(["Done", "Twice"]);
  });

  it("a reviewer cannot use the owner's key to pass as the owner", async () => {
    const { token } = await f.link();
    const { id } = await f.comment(token);
    await act(id, "replies", { body: "Done" }, "owner-reply-1");
    const res = await request(`/api/review/${token}/comments`, keyed({ authorName: "Owner", body: "Done", parentId: id }, "owner-reply-1"));
    expect(res.status).toBe(409);
  });

  it("refuses an empty reply", async () => {
    const { token } = await f.link();
    const { id } = await f.comment(token);
    expect((await act(id, "replies", { body: "  " })).status).toBe(400);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM review_comments").first<{ n: number }>())!.n).toBe(1);
  });
});

describe("the owner's own comment on a take (#1091)", () => {
  const pin = { body: "Check the lip", objectId: "a", anchor: { x: 0, y: 1, z: 0 } };
  const post = (body: unknown, key?: string, takeId = f.take.id, user = f.owner) =>
    requestAs(user, `/api/takes/${takeId}/review/comments`, keyed(body, key));
  const mine = async () => (await api(f.owner, `/api/scenes/${f.scene.id}/review`)).threads as any[];

  it("is posted by the account in one request, with no link made", async () => {
    const res = await post(pin);
    expect(res.status).toBe(201);
    expect((await res.json() as any).threads).toMatchObject([{ linkId: null, takeId: f.take.id, byOwner: true, objectId: "a", anchor: pin.anchor, body: "Check the lip", takeName: f.take.name }]);
    expect(await api(f.owner, `/api/scenes/${f.scene.id}/review-links`)).toEqual([]);
    expect(await mine()).toHaveLength(1);
  });

  it("is never shown on a review link of that take, made before or after, by reading, posting or live", async () => {
    const before = await f.link();
    const page = await listen(before.token, "Ada");
    await page.next();
    try {
      const { id } = await (await post(pin)).json() as { id: string };
      await requestAs(f.owner, `/api/scenes/${f.scene.id}/review/threads/${id}/replies`, keyed({ body: "Still to do" }));
      const after = await f.link();
      for (const { token } of [before, after]) expect(await threadsOf(token)).toEqual([]);
      // A reviewer cannot answer or resolve it either.
      expect((await request(`/api/review/${before.token}/comments`, json("POST", { authorName: "Ada", body: "Hi", parentId: id }))).status).toBe(400);
      expect((await request(`/api/review/${before.token}/comments/${id}/resolve`, { method: "POST" })).status).toBe(404);
      await f.comment(before.token);
      const live = await page.next();
      expect(live.threads).toHaveLength(1);
      expect(JSON.stringify(live)).not.toContain("Check the lip");
      expect((await mine()).map((t) => t.linkId === null)).toEqual([false, true]);
    } finally { page.ws.close(1000); }
  });

  it("the owner answers, resolves and reopens it like any thread", async () => {
    const { id } = await (await post(pin)).json() as { id: string };
    const act = (action: string, body: unknown = {}) => requestAs(f.owner, `/api/scenes/${f.scene.id}/review/threads/${id}/${action}`, keyed(body, action === "replies" ? "take-reply-1" : undefined));
    expect((await act("replies", { body: "Done" })).status).toBe(201);
    expect((await act("replies", { body: "Done" })).status).toBe(200);
    await act("resolve");
    expect(await mine()).toMatchObject([{ resolvedAt: expect.any(String), replies: [{ body: "Done", byOwner: true }] }]);
    await act("reopen");
    expect(await mine()).toMatchObject([{ resolvedAt: null }]);
  });

  it("keeps the exact cue and tick of a playback comment, and refuses one the take does not have", async () => {
    const score = threeRoomScore();
    await change(f.owner, f.scene.id, [{ type: "set scene setting", key: PLAYBACK_SETTINGS_KEY, value: score }]);
    const take = await f.saveTake(), cueId = score.cues[0].id, tick = seconds(2);
    expect((await post({ body: "Too early", playback: { cueId, tick } }, undefined, take.id)).status).toBe(201);
    expect(await mine()).toMatchObject([{ playback: { takeId: take.id, cueId, tick, frameRate: score.frameRate }, objectId: null }]);
    expect((await post({ body: "x", playback: { cueId: "cue-none", tick } }, undefined, take.id)).status).toBe(400);
    expect((await post({ body: "x", playback: { cueId, tick: score.durationTicks + 1 } }, undefined, take.id)).status).toBe(400);
    expect((await post({ body: "x", playback: { cueId, tick } })).status).toBe(400);
  });

  it("needs exactly one anchor, on something in the take", async () => {
    const playback = { cueId: "c", tick: 0 };
    for (const body of [{ body: "x" }, { body: "x", objectId: "a" }, { body: "x", anchor: pin.anchor }, { ...pin, playback }, { ...pin, objectId: "gone" }, { ...pin, authorName: "Ada" }, { ...pin, body: " " }])
      expect((await post(body)).status, JSON.stringify(body)).toBe(400);
    expect(await mine()).toEqual([]);
  });

  it("posts once for a repeated key and answers 404 to another account", async () => {
    expect((await post(pin, "take-comment-1")).status).toBe(201);
    expect((await post(pin, "take-comment-1")).status).toBe(200);
    expect((await post({ ...pin, body: "Other" }, "take-comment-1")).status).toBe(409);
    expect((await post(pin, undefined, f.take.id, f.other)).status).toBe(404);
    expect((await post(pin, undefined, "take-none")).status).toBe(404);
    expect(await mine()).toHaveLength(1);
  });

  it("goes with the account", async () => {
    await post(pin);
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(f.owner.id).run();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM review_take_comments").first<{ n: number }>())!.n).toBe(0);
  });
});

describe("what reviewers said, on each take (#1092)", () => {
  const mine = (takes: any[], id = f.take.id) => takes.find((t) => t.id === id);
  const list = async () => (await api(f.owner, `/api/scenes/${f.scene.id}/takes`)) as { takes: any[]; settings: any };

  it("shows the latest decision and the open comments, on the list and on the take", async () => {
    const { token } = await f.link();
    await f.decide(token, "changes_requested", "Bo");
    await f.decide(token, "approved", "Ada");
    const { id } = await f.comment(token);
    await f.comment(token, { body: "Second" });
    await request(`/api/review/${token}/comments`, json("POST", { authorName: "Ada", body: "A reply is not a thread", parentId: id }));
    await requestAs(f.owner, `/api/takes/${f.take.id}/review/comments`, json("POST", { body: "Mine", objectId: "a", anchor: { x: 0, y: 0, z: 0 } }));
    const expected = { latestDecision: { decision: "approved", reviewerName: "Ada", createdAt: expect.any(String) }, openComments: 3 };
    expect(mine((await list()).takes).review).toEqual(expected);
    expect((await api(f.owner, `/api/takes/${f.take.id}`)).review).toEqual(expected);
    await requestAs(f.owner, `/api/scenes/${f.scene.id}/review/threads/${id}/resolve`, { method: "POST" });
    expect(mine((await list()).takes).review.openComments).toBe(2);
  });

  it("keeps each take's own answer, and says nothing where nobody has", async () => {
    const { token } = await f.link();
    await f.decide(token);
    const second = await f.saveTake();
    const { takes } = await list();
    expect(mine(takes).review.latestDecision.decision).toBe("approved");
    expect(mine(takes, second.id)).not.toHaveProperty("review");
  });

  it("never changes the owner's approved take", async () => {
    const before = (await list()).settings;
    await f.decide((await f.link()).token, "approved");
    const after = await list();
    expect(after.settings).toEqual(before);
    expect(after.takes.filter((t) => t.approved)).toEqual([]);
  });

  it("asks the database as many times for many decided takes as for none", async () => {
    const count = async () => {
      const spy = vi.spyOn(env.DB, "prepare");
      try { await listTakes(env, f.owner.id, f.scene.id); return spy.mock.calls.length; } finally { spy.mockRestore(); }
    };
    const before = await count();
    for (let i = 0; i < 3; i++) await f.saveTake();
    for (const take of (await list()).takes) await f.decide((await f.link({ takeId: take.id })).token);
    const decisions = (await list()).takes.map((t) => t.review?.latestDecision.decision);
    expect(decisions.length).toBeGreaterThanOrEqual(4);
    expect(decisions.every((d) => d === "approved")).toBe(true);
    expect(before).toBeGreaterThan(0);
    expect(await count()).toBe(before);
  });
});

describe("the owner's open Studio (#1094)", () => {
  it("hears of a reviewer's comment, reply, resolve and decision, and can read them at once", async () => {
    const { token } = await f.link();
    const editor = await studio(f.owner, f.scene.id);
    try {
      const { id } = await f.comment(token);
      expect(await editor.next()).toEqual({ type: "review", change: "comments" });
      expect((await api(f.owner, `/api/scenes/${f.scene.id}/review`)).threads).toMatchObject([{ id, body: "Lower the truss" }]);
      await request(`/api/review/${token}/comments`, json("POST", { authorName: "Ada", body: "And the drape", parentId: id }));
      expect(await editor.next()).toEqual({ type: "review", change: "comments" });
      await request(`/api/review/${token}/comments/${id}/resolve`, { method: "POST" });
      expect(await editor.next()).toEqual({ type: "review", change: "comments" });
      await f.decide(token);
      expect(await editor.next()).toEqual({ type: "review", change: "decision" });
      // The owner's own comment on a take reaches their other tabs.
      await requestAs(f.owner, `/api/takes/${f.take.id}/review/comments`, json("POST", { body: "Mine", objectId: "a", anchor: { x: 0, y: 0, z: 0 } }));
      expect(await editor.next()).toEqual({ type: "review" });
    } finally { editor.ws.close(1000); }
  });

  it("knows who is reviewing: on opening, joining, renaming and leaving, but not on every camera move", async () => {
    const { token, link } = await f.link();
    const ada = await listen(token, "Ada");
    const { self } = await ada.next();
    const editor = await studio(f.owner, f.scene.id);
    const presence = (...names: string[]) => ({ type: "review-presence", reviewers: names.map((name) => ({ sid: expect.any(String), linkId: link.id, name })) });
    try {
      expect(await editor.next()).toEqual({ type: "review-presence", reviewers: [{ sid: self, linkId: link.id, name: "Ada" }] });
      const bo = await listen(token, "Bo");
      expect(await editor.next()).toEqual(presence("Ada", "Bo"));
      bo.ws.send(JSON.stringify({ type: "presence", camera: { position: { x: 1, y: 2, z: 3 }, target: { x: 0, y: 0, z: 0 } } }));
      bo.ws.send(JSON.stringify({ type: "presence", name: "Bea" }));
      expect(await editor.next()).toEqual(presence("Ada", "Bea"));
      bo.ws.close(1000);
      expect(await editor.next()).toEqual(presence("Ada"));
    } finally { editor.ws.close(1000); ada.ws.close(1000); }
  });

  it("never passes an owner's event to a reviewer", async () => {
    const { token } = await f.link();
    const page = await listen(token, "Ada");
    await page.next();
    const editor = await studio(f.owner, f.scene.id);
    await editor.next();
    try {
      for (const type of ["proposal", "job", "review"]) await tellOwners(env, f.owner.id, f.scene.id, { type });
      expect([await editor.next(), await editor.next(), await editor.next()]).toEqual([{ type: "proposal" }, { type: "job" }, { type: "review" }]);
      // The next thing the reviewer hears is the comment, and nothing came before it.
      await f.comment(token);
      expect(await page.next()).toMatchObject({ type: "comments" });
      expect(page.inbox).toEqual([]);
    } finally { editor.ws.close(1000); page.ws.close(1000); }
  });
});
