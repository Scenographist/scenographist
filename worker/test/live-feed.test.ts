// #1144: an account's live channel. Only its owner's open, signed-in pages hear about a change, in order.
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { KEPT, MAX_SOCKETS } from "../durable/UserFeed";
import { startJob, type GenerationMessage } from "../queue";
import { registerAdapter } from "../services/adapters";
import { publishChange } from "../services/feed";
import { insertJob } from "../services/jobs";
import type { FeedMessage } from "../../shared/live-feed";
import { ensureDressColumns, insertJobRow } from "./fixtures/dress-columns";
import { registerUser, request, requestAs, resetDatabase, TEST_ORIGIN, type TestUser } from "./helpers";

let owner: TestUser, other: TestUser;
const upgrade = { headers: { Upgrade: "websocket" } };
const feed = (user = owner) => env.USER_FEED!.get(env.USER_FEED!.idFromName(user.id));
const change = (id: string, status = "running") => publishChange(env, owner.id, { topic: "job", id, status });
interface Page { ws: WebSocket; got: FeedMessage[]; closed: number[] }
async function open(user = owner, query = ""): Promise<Page> {
  const res = await requestAs(user, `/api/feed${query}`, upgrade);
  expect(res.status).toBe(101);
  const page: Page = { ws: res.webSocket!, got: [], closed: [] };
  page.ws.addEventListener("message", (e) => { if (e.data !== "pong") page.got.push(JSON.parse(e.data as string)); });
  page.ws.addEventListener("close", (e) => page.closed.push(e.code));
  page.ws.accept();
  await vi.waitFor(() => expect(page.got.length).toBeGreaterThan(0));
  return page;
}
const changes = (page: Page) => page.got.flatMap((m) => (m.type === "change" ? [m] : []));

beforeEach(async () => {
  await resetDatabase();
  await ensureDressColumns();
  owner = await registerUser("live-owner@example.test");
  other = await registerUser("live-other@example.test");
});
afterEach(() => vi.restoreAllMocks());

describe("who may listen", () => {
  it("needs a session, an upgrade and this site's own page", async () => {
    expect((await request("/api/feed", upgrade)).status).toBe(401);
    expect((await requestAs(owner, "/api/feed")).status).toBe(426);
    expect((await requestAs(owner, "/api/feed", { headers: { Upgrade: "websocket", Origin: "https://evil.example" } })).status).toBe(403);
    expect((await requestAs(owner, "/api/feed", { headers: { Upgrade: "websocket", Origin: TEST_ORIGIN } })).status).toBe(101);
  });
  it("sends an account's changes to that account alone", async () => {
    const mine = await open(), mineToo = await open(), theirs = await open(other);
    await insertJobRow({ id: "j-1", userId: owner.id, status: "queued", request: { prompt: "chair" } });
    expect((await requestAs(owner, "/api/jobs/j-1/cancel", { method: "POST" })).status).toBe(200);
    for (const page of [mine, mineToo])
      await vi.waitFor(() => expect(changes(page)).toEqual([{ type: "change", seq: 1, topic: "job", id: "j-1", status: "cancelled", progress: 0, sceneId: null }]));
    await publishChange(env, other.id, { topic: "export", id: "e-1", status: "succeeded" });
    await vi.waitFor(() => expect(changes(theirs)).toEqual([{ type: "change", seq: 1, topic: "export", id: "e-1", status: "succeeded" }]));
    expect(changes(mine)).toHaveLength(1);
  });
  it("closes a page whose session has ended, before sending it anything more", async () => {
    const page = await open();
    expect((await requestAs(owner, "/api/logout", { method: "POST" })).ok).toBe(true);
    await change("j-2");
    await vi.waitFor(() => expect(page.closed).toEqual([4401]));
    expect(changes(page)).toEqual([]);
  });
  it("limits the pages of one account", async () => {
    for (let n = 0; n < MAX_SOCKETS; n++) await open();
    expect((await requestAs(owner, "/api/feed", upgrade)).status).toBe(503);
    expect((await requestAs(other, "/api/feed", upgrade)).status).toBe(101);
  });
});

it("spends its own requests, not the ones the page needs", async () => {
  const keys: string[] = [];
  const limited = { ...env, RL_DEFAULT: { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: !key.startsWith("RL_DEFAULT:feed:") }; } } } as typeof env;
  const ask = (path: string) => app.fetch(new Request(`${TEST_ORIGIN}${path}`, { headers: { Upgrade: "websocket", Cookie: owner.cookie } }), limited);
  expect((await ask("/api/feed")).status).toBe(429);
  expect((await ask("/api/projects")).status).toBe(200);
  expect(keys).toEqual([`RL_DEFAULT:feed:user:${owner.id}`, `RL_DEFAULT:user:${owner.id}`]);
});

describe("order and recovery", () => {
  it("numbers changes and sends them in order, also when several arrive at once", async () => {
    const page = await open();
    await Promise.all(Array.from({ length: 30 }, (_, n) => change(`j-${n}`)));
    await vi.waitFor(() => expect(changes(page)).toHaveLength(30));
    expect(changes(page).map((c) => c.seq)).toEqual(Array.from({ length: 30 }, (_, n) => n + 1));
  });
  it("gives a page that comes back what it missed, once", async () => {
    await change("a"); await change("b"); await change("c");
    const page = await open(owner, "?after=1");
    await vi.waitFor(() => expect(changes(page).map((c) => c.id)).toEqual(["b", "c"]));
    expect(page.got[0]).toEqual({ type: "hello", seq: 3, ago: expect.any(Number) });
    expect(changes(await open(owner, "?after=3"))).toEqual([]);
    // A page opened anew reads everything itself.
    expect((await open()).got).toEqual([{ type: "hello", seq: 3, ago: expect.any(Number) }]);
    expect((await open(other)).got).toEqual([{ type: "hello", seq: 0, ago: null }]);
  });
  it("says so when what was missed is no longer kept, or the number is not one it gave", async () => {
    for (let n = 0; n < KEPT + 5; n++) await change(`j-${n}`);
    const late = await open(owner, "?after=2");
    await vi.waitFor(() => expect(late.got.at(-1)).toEqual({ type: "reset", seq: KEPT + 5 }));
    expect(changes(late)).toEqual([]);
    for (const after of ["999999", "-1", "x", ""]) expect((await open(owner, `?after=${after}`)).got[0].type).toBe("reset");
  });
  it("forgets changes after an hour and never uses a number twice", async () => {
    await change("a");
    await runInDurableObject(feed(), (_, state) => { state.storage.sql.exec("UPDATE changes SET at = 0"); });
    expect(await runDurableObjectAlarm(feed())).toBe(true);
    await runInDurableObject(feed(), async (_, state) => {
      expect(state.storage.sql.exec("SELECT * FROM changes").toArray()).toEqual([]);
      expect(await state.storage.getAlarm()).toBeNull();
    });
    const page = await open(owner, "?after=0");
    await vi.waitFor(() => expect(page.got.at(-1)).toEqual({ type: "reset", seq: 1 }));
    await change("b");
    await vi.waitFor(() => expect(changes(page).map((c) => c.seq)).toEqual([2]));
  });
});

describe("what is told", () => {
  it("follows a job with no scene from queued to running", async () => {
    const page = await open(), messages: GenerationMessage[] = [];
    env.TRIPO_API_KEY = "mock";
    const restore = registerAdapter({
      kind: "prompt", provider: "tripo", secret: "TRIPO_API_KEY",
      start: async () => ({ taskId: "remote", stage: "model", quality: null }),
      poll: async () => ({ status: "running", progress: 0 }),
    });
    vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => { messages.push(body as GenerationMessage); return undefined as never; });
    try {
      const job = await insertJob(env, { userId: owner.id, request: { kind: "prompt", provider: "tripo", prompt: "a secret chair", userId: owner.id } as never });
      expect(await startJob(messages[0], env)).toBe("started");
      await vi.waitFor(() => expect(changes(page).map((c) => [c.id, c.status])).toEqual([[job.id, "queued"], [job.id, "running"]]));
      expect(JSON.stringify(page.got)).not.toContain("secret");
    } finally { restore(); }
  });
  it("never fails the work: no channel, or one that is down", async () => {
    await publishChange({ ...env, USER_FEED: undefined }, owner.id, { topic: "job", id: "a", status: "running" });
    vi.spyOn(env.USER_FEED!, "get").mockImplementation(() => { throw new Error("down"); });
    await insertJobRow({ id: "j-1", userId: owner.id, status: "queued", request: { prompt: "chair" } });
    expect((await requestAs(owner, "/api/jobs/j-1/cancel", { method: "POST" })).status).toBe(200);
    const res = await app.fetch(new Request(`${TEST_ORIGIN}/api/feed`, { headers: { Upgrade: "websocket", Cookie: owner.cookie } }), { ...env, USER_FEED: undefined } as typeof env);
    expect(res.status).toBe(503);
  });
});
