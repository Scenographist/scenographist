/** The owner's notices (#1093): one per event, kept until read, and never anyone else's. Synthetic data only. */
import { env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleGenerationBatch, startJob, type GenerationMessage } from "../queue";
import { registerAdapter, type PollResult } from "../services/adapters";
import { cancelJob, insertJob } from "../services/jobs";
import { notify, notifyJob } from "../services/notifications";
import { providerGlb } from "./fixtures/provider-assets";
import { json, request, requestAs, type TestUser } from "./helpers";
import { api, keyed, reviewFixture, type ReviewFixture } from "./review-fixture";

let f: ReviewFixture;
beforeEach(async () => { f = await reviewFixture(); });
afterEach(() => { vi.restoreAllMocks(); });

const list = (user: TestUser, query = "") => api(user, `/api/notifications${query}`);
const stored = async () => (await env.DB.prepare("SELECT user_id, kind, event_key FROM notifications ORDER BY seq").all()).results;
const broken = () => {
  const real = env.DB.prepare.bind(env.DB);
  return vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
    if (sql.includes("INTO notifications")) throw new Error("Synthetic storage failure");
    return real(sql);
  });
};

describe("a reviewer's words reach the owner", () => {
  it("makes one notice for a decision, for the scene's owner and nobody else", async () => {
    const { token } = await f.link();
    await f.decide(token);
    expect(await list(f.owner)).toMatchObject({
      unread: 1,
      notifications: [{ kind: "review_decision", text: `Ada approved ${f.take.name}`, sceneId: f.scene.id, sceneTitle: "Hall", href: `/studio/${f.scene.id}?review=1`, read: false }],
    });
    expect(await list(f.other)).toEqual({ notifications: [], unread: 0, cursor: 0 });
    expect(await stored()).toHaveLength(1);
  });

  it("sends the counts with the account answer, each account its own, and still answers when they cannot be read", async () => {
    const { token } = await f.link();
    await f.decide(token);
    const counts = async (user: TestUser) => (await api(user, "/api/auth/user")).waiting;
    expect([await counts(f.owner), await counts(f.other)]).toEqual([{ notices: 1, proposals: 0 }, { notices: 0, proposals: 0 }]);
    const real = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (sql.includes("FROM notifications")) throw new Error("Synthetic storage failure");
      return real(sql);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await api(f.owner, "/api/auth/user")).toMatchObject({ id: f.owner.id, waiting: null });
  });

  it("makes one notice for a comment however often it is retried", async () => {
    const { token } = await f.link();
    await f.comment(token, {}, "reviewer-key-1");
    await f.comment(token, {}, "reviewer-key-1");
    expect((await list(f.owner)).notifications.map((n: any) => n.text)).toEqual([`Ada commented on ${f.take.name}: Lower the truss`]);
  });

  it("makes none for the owner's own reply, comment or resolve", async () => {
    const { token } = await f.link();
    const { id } = await f.comment(token);
    const before = await stored();
    await requestAs(f.owner, `/api/scenes/${f.scene.id}/review/threads/${id}/replies`, keyed({ body: "Done" }));
    await requestAs(f.owner, `/api/scenes/${f.scene.id}/review/threads/${id}/resolve`, keyed({}));
    await requestAs(f.owner, `/api/takes/${f.take.id}/review/comments`, keyed({ body: "Mine", objectId: "a", anchor: { x: 0, y: 0, z: 0 } }));
    expect(await stored()).toEqual(before);
  });

  it("keeps the review when the notice cannot be stored, and a retry stores it", async () => {
    const { token } = await f.link();
    const failing = broken();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await f.comment(token, {}, "reviewer-key-1");
    await f.decide(token);
    failing.mockRestore();
    expect(await stored()).toEqual([]);
    const review = await api(f.owner, `/api/scenes/${f.scene.id}/review`);
    expect([review.threads.length, review.decisions.length]).toEqual([1, 1]);
    await f.comment(token, {}, "reviewer-key-1");
    expect((await stored()).map((r) => r.kind)).toEqual(["review_comment"]);
  });
});

describe("notify", () => {
  const paid = () => ({ userId: f.owner.id, kind: "invoice.payment_failed" as const, subjectId: "in_synthetic", eventKey: "stripe:evt_synthetic" });
  it("is idempotent per event, also when repeats race, and separate per account", async () => {
    expect(await Promise.all([notify(env, paid()), notify(env, paid()), notify(env, paid())]).then((r) => r.filter(Boolean))).toHaveLength(1);
    expect(await notify(env, paid())).toBe(false);
    expect(await notify(env, { ...paid(), userId: f.other.id })).toBe(true);
    expect(await list(f.owner)).toMatchObject({ unread: 1, notifications: [{ kind: "invoice.payment_failed", text: "A payment did not go through", href: "/settings", sceneId: null }] });
  });
  it("writes nothing for a scene the account does not own, or an unknown account, and does not throw", async () => {
    expect(await notify(env, { userId: f.other.id, kind: "review_comment", sceneId: f.scene.id, eventKey: "x" })).toBe(false);
    expect(await notify(env, { ...paid(), userId: "user-none" })).toBe(false);
    expect(await stored()).toEqual([]);
  });
});

describe("reading", () => {
  const some = async (n: number) => { for (let i = 0; i < n; i++) await notify(env, { userId: f.owner.id, kind: "job_succeeded", sceneId: f.scene.id, eventKey: `job:${i}` }); };

  it("gives a client that was away everything it missed, page by page", async () => {
    await some(1);
    const { cursor } = await list(f.owner);
    for (let i = 1; i <= 60; i++) await notify(env, { userId: f.owner.id, kind: "job_succeeded", eventKey: `late:${i}` });
    const seen: number[] = [];
    let at = cursor;
    for (;;) {
      const page = await list(f.owner, `?since=${at}`);
      if (!page.notifications.length) { expect(page.cursor).toBe(at); break; }
      seen.push(...page.notifications.map((n: any) => n.seq));
      at = page.cursor;
    }
    expect(new Set(seen).size).toBe(60);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect((await requestAs(f.owner, "/api/notifications?since=x")).status).toBe(400);
  });

  it("clears unread on read, one at a time or up to the newest shown, and shows it on the dashboard", async () => {
    await some(3);
    const { notifications } = await list(f.owner);
    const unread = async () => [(await list(f.owner)).unread, (await api(f.owner, "/api/dashboard/needs-you")).unreadNotices];
    expect(await unread()).toEqual([3, 3]);
    expect(await (await requestAs(f.owner, `/api/notifications/${notifications[2].id}/read`, { method: "POST" })).json()).toEqual({ unread: 2 });
    expect(await unread()).toEqual([2, 2]);
    // One that arrives after the list was read stays unread.
    await notify(env, { userId: f.owner.id, kind: "job_failed", eventKey: "after" });
    expect((await requestAs(f.owner, "/api/notifications/read", json("POST", { through: notifications[0].seq }))).status).toBe(200);
    expect(await unread()).toEqual([1, 1]);
    expect((await requestAs(f.owner, "/api/notifications/read", json("POST", {}))).status).toBe(400);
  });

  it("is closed to another account and to a review link", async () => {
    await some(1);
    const [{ id, seq }] = (await list(f.owner)).notifications;
    expect((await requestAs(f.other, `/api/notifications/${id}/read`, { method: "POST" })).status).toBe(404);
    await requestAs(f.other, "/api/notifications/read", json("POST", { through: seq }));
    expect((await list(f.owner)).unread).toBe(1);
    const { token } = await f.link();
    expect((await request("/api/notifications", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
  });

  it("hides a notice with its deleted scene, and removes all of them with the account", async () => {
    await some(1);
    await notify(env, { userId: f.other.id, kind: "job_failed", eventKey: "theirs" });
    await env.DB.prepare("UPDATE scenes SET deleted_at = ? WHERE id = ?").bind(new Date().toISOString(), f.scene.id).run();
    expect(await list(f.owner)).toMatchObject({ notifications: [], unread: 0 });
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(f.owner.id).run();
    expect(await stored()).toMatchObject([{ user_id: f.other.id }]);
  });
});

describe("a job that ends", () => {
  let messages: GenerationMessage[], key: string | undefined, restore: () => void;
  const start = vi.fn(async () => ({ taskId: "remote", stage: "model", quality: null }));
  const poll = vi.fn<() => Promise<PollResult>>();
  beforeEach(() => {
    messages = [];
    key = env.TRIPO_API_KEY;
    env.TRIPO_API_KEY = "recorded-only";
    start.mockReset().mockResolvedValue({ taskId: "remote", stage: "model", quality: null });
    restore = registerAdapter({ kind: "object", provider: "tripo", secret: "TRIPO_API_KEY", start, poll });
    vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => { messages.push(body as GenerationMessage); return undefined as never; });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => { restore(); env.TRIPO_API_KEY = key; });
  // A job on a scene names its scene and object in the message too, as dressObject writes it.
  const insert = () => {
    const place = { sceneId: f.scene.id, objectId: "a" };
    const request = { kind: "object" as const, provider: "tripo" as const, userId: f.owner.id, ...place, prompt: "Synthetic", quality: "draft" as const };
    return insertJob(env, { userId: f.owner.id, ...place, request });
  };
  const alarm = (id: string) => runDurableObjectAlarm(env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id)));
  const status = (id: string) => env.DB.prepare("SELECT status FROM generation_jobs WHERE id = ?").bind(id).first("status");

  it("tells its owner once when it failed at the provider", async () => {
    const job = await insert();
    await startJob(messages[0], env);
    expect(await stored()).toEqual([]);
    poll.mockResolvedValue({ status: "failed", error: "Synthetic refusal" });
    await alarm(job.id);
    await notifyJob(env, job.id);
    expect((await list(f.owner)).notifications).toMatchObject([{ kind: "job_failed", text: "Job failed · Synthetic refusal", href: "/queue?status=failed", sceneId: f.scene.id }]);
    expect(await list(f.other)).toMatchObject({ notifications: [] });
  });

  it("tells its owner once when it succeeded", async () => {
    const job = await insert();
    await startJob(messages[0], env);
    vi.stubGlobal("fetch", vi.fn(async () => { const bytes = providerGlb(); return new Response(bytes, { headers: { "Content-Length": String(bytes.length) } }); }));
    try {
      poll.mockResolvedValue({ status: "succeeded", outputs: [{ format: "glb", url: "https://provider.test/model.glb" }] } as PollResult);
      await alarm(job.id);
    } finally { vi.unstubAllGlobals(); }
    expect(await status(job.id)).toBe("succeeded");
    expect((await list(f.owner)).notifications).toMatchObject([{ kind: "job_succeeded", text: "Job finished", href: `/studio/${f.scene.id}` }]);
  });

  it("tells its owner when it could not be started, or its start is not known", async () => {
    const first = await insert(), second = await insert();
    start.mockRejectedValue(new TypeError("Synthetic lost answer"));
    const message = (body: GenerationMessage) => ({ body, attempts: 9, ack: () => {}, retry: () => {} });
    await handleGenerationBatch({ queue: "synthetic", messages: messages.map(message) } as never, env);
    expect([await status(first.id), await status(second.id)]).toEqual(["failed", "failed"]);
    expect((await stored()).map((r) => r.event_key).sort()).toEqual([first.id, second.id].map((id) => `job:${id}:failed`).sort());
  });

  it("says nothing about a job the owner cancelled", async () => {
    const job = await insert();
    await cancelJob(env, f.owner.id, job.id);
    await notifyJob(env, job.id);
    expect(await stored()).toEqual([]);
  });

  it("ends as it should when the notice cannot be stored", async () => {
    const job = await insert();
    await startJob(messages[0], env);
    const failing = broken();
    poll.mockResolvedValue({ status: "failed", error: "Synthetic refusal" });
    await alarm(job.id);
    failing.mockRestore();
    expect(await status(job.id)).toBe("failed");
  });
});
