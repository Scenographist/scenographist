/** #1369 and the first part of #1373: what a chat or session made is in its own folder and goes with it. No model or provider is called. */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionRoot, userRoot } from "../lib/storage-keys";
import { copyOldPictures, filesUnder } from "../services/chatFiles";
import { sweepDeleted } from "../services/deletions";
import { insertJob } from "../services/jobs";
import { priceTable, spendCeiling } from "../services/pricing";
import { assertJobSource } from "../services/jobSource";
import { WorkSessions, workSessionId } from "../services/sessions";
import { requireStorageRoom } from "../services/storage-limit";
import type { ChatMessage } from "../../shared/schema";
import { fundWallet, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";

// Synthetic: no price is approved, and an image needs one, a confirmation and credits (#838).
const PRICE = { kind: "image", provider: "workersai", quality: "draft" as const, credits: 3, minutes: 1 };
let a: TestUser, b: TestUser, project: Record<string, string>, scene: Record<string, string>;
const store = new WorkSessions(env);
const chat = async (u: TestUser) => ((await (await requestAs(u, `/api/projects/${project[u.id]}/chats`, json("POST", { title: "x" }))).json()) as { id: string }).id;
const say = (u: TestUser, id: string) => requestAs(u, `/api/chats/${id}/messages`, json("POST", { content: "a red wall", confirm: { credits: PRICE.credits, operationId: crypto.randomUUID() } }));
const messages = async (u: TestUser, id: string) => (await (await requestAs(u, `/api/chats/${id}/messages`)).json()) as ChatMessage[];
const under = (prefix: string) => filesUnder(env, prefix);
const everything = () => under("users/");
/** A message from before chats had folders. */
async function old(u: TestUser, chatId: string, name: string, put = true) {
  const key = `${userRoot(u.id)}2025-01-01/asset-${name}.jpg`;
  if (put) await env.BUCKET.put(key, new TextEncoder().encode(name), { httpMetadata: { contentType: "image/jpeg" }, customMetadata: { userId: u.id } });
  await env.DB.prepare("INSERT INTO chat_messages (id, chat_id, project_id, user_id, role, content, outputs, created_at) VALUES (?, ?, ?, ?, 'assistant', 'made', ?, ?)")
    .bind(`m-${name}`, chatId, project[u.id], u.id, JSON.stringify([{ id: name, type: "image", url: `/api/assets/${key}`, prompt: "about /sessions/ of old" }]), "2025-01-01T00:00:00.000Z").run();
  return key;
}
beforeEach(async () => {
  await resetDatabase();
  for (const key of await everything()) await env.BUCKET.delete(key);
  [a, b] = [await registerUser("files-a@example.test"), await registerUser("files-b@example.test")];
  priceTable.push(PRICE);
  spendCeiling.approved = { accountCredits: 1000, totalCredits: 1000, days: 30 };
  for (const u of [a, b]) await fundWallet(u.id, 100_000_000);
  [project, scene] = [{}, {}];
  for (const u of [a, b]) ({ projectId: project[u.id], id: scene[u.id] } = await createScene(u));
  vi.spyOn(env.AI, "run").mockImplementation((async (_m: string, input: object) => ("messages" in input ? { response: "a wall" } : { image: btoa("picture") })) as never);
});
afterEach(() => {
  priceTable.splice(priceTable.indexOf(PRICE), 1);
  spendCeiling.approved = null;
  vi.restoreAllMocks();
  delete (env as unknown as Record<string, unknown>).MESHY_API_KEY;
});

describe("the folder of a chat", () => {
  it("holds only what that chat made, for two people with two chats each", async () => {
    const chats = [[a, await chat(a)], [a, await chat(a)], [b, await chat(b)], [b, await chat(b)]] as const;
    for (const [u, id] of chats) expect((await say(u, id)).status).toBe(201);
    for (const [u, id] of chats) {
      const [url] = (await messages(u, id)).flatMap((m) => m.outputs ?? []).map((o) => o.url);
      expect(await under(sessionRoot(u.id, id))).toEqual([url.replace("/api/assets/", "")]);
      expect((await requestAs(u, url)).status).toBe(200);
      expect((await requestAs(u === a ? b : a, url)).status).toBe(403);
    }
  });

  it("goes with the chat, and leaves other chats and attached files alone", async () => {
    const [gone, stays, theirs] = [await chat(a), await chat(a), await chat(b)], attached = `${userRoot(a.id)}2025-01-01/mine.png`;
    await env.BUCKET.put(attached, "x");
    const first = await old(a, gone, "one");
    await old(a, stays, "two"); await old(b, theirs, "three");
    await copyOldPictures(env);
    await say(a, gone); await say(a, stays);
    const before = await everything(), its = [first, ...await under(sessionRoot(a.id, gone))];
    expect(its).toHaveLength(3);
    expect((await requestAs(b, `/api/chats/${gone}`, { method: "DELETE" })).status).toBe(404);
    expect(await everything()).toEqual(before);
    expect((await requestAs(a, `/api/chats/${gone}`, { method: "DELETE" })).status).toBe(204);
    expect(await everything()).toEqual(before.filter((k) => !its.includes(k)));
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE chat_id = ?").bind(gone).first("n")).toBe(0);
  });

  it("keeps a picture that a scene still uses, at the address the scene has", async () => {
    const id = await chat(a), first = await old(a, id, "one");
    await copyOldPictures(env);
    await say(a, id);
    const [copy, made] = (await under(sessionRoot(a.id, id))).sort((x) => (x.includes("/moved/") ? -1 : 1));
    await env.DB.prepare("UPDATE scenes SET graph = json_set(graph, '$.settings.one', ?, '$.settings.two', ?) WHERE id = ?").bind(first, made, scene[a.id]).run();
    expect((await requestAs(a, `/api/chats/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await under(userRoot(a.id))).sort()).toEqual([first, made].sort());
    expect(await env.BUCKET.head(copy)).toBeNull();
  });

  it("can be asked to go again after storage failed half way", async () => {
    const id = await chat(a);
    await say(a, id);
    vi.spyOn(env.BUCKET, "delete").mockRejectedValueOnce(new Error("stopped"));
    expect((await requestAs(a, `/api/chats/${id}`, { method: "DELETE" })).status).toBe(500);
    expect(await messages(a, id)).toHaveLength(2);
    expect((await requestAs(a, `/api/chats/${id}`, { method: "DELETE" })).status).toBe(204);
    expect(await under(sessionRoot(a.id, id))).toEqual([]);
  });

  it("does not come back when the chat is deleted while a picture is being made", async () => {
    const id = await chat(a);
    vi.mocked(env.AI.run).mockImplementation((async (_m: string, input: object) => {
      if ("messages" in input) return { response: "a wall" };
      expect((await requestAs(a, `/api/chats/${id}`, { method: "DELETE" })).status).toBe(204);
      return { image: btoa("late") };
    }) as never);
    expect((await say(a, id)).status).toBe(404);
    expect(await under(sessionRoot(a.id, id))).toEqual([]);
  });

  it("takes a picture along that arrives between its files and its rows", async () => {
    const id = await chat(a), late = `${sessionRoot(a.id, id)}late.jpg`, batch = env.DB.batch.bind(env.DB);
    vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => { await env.BUCKET.put(late, "x"); return batch(statements); });
    expect((await requestAs(a, `/api/chats/${id}`, { method: "DELETE" })).status).toBe(204);
    expect(await env.BUCKET.head(late)).toBeNull();
  });

  it("goes when its project is deleted for good", async () => {
    const id = await chat(a);
    const key = await old(a, id, "one");
    await copyOldPictures(env);
    expect((await requestAs(a, `/api/projects/${project[a.id]}`, { method: "DELETE" })).status).toBe(204);
    expect(await env.BUCKET.head(key)).not.toBeNull();
    expect(await sweepDeleted(env, Date.now() + 90 * 86_400_000)).toEqual({ deleted: 1, failed: 0 });
    expect([await env.BUCKET.head(key), await under(sessionRoot(a.id, id))]).toEqual([null, []]);
  });
});

describe("pictures from before", () => {
  const text = async (u: TestUser, url: string) => (await requestAs(u, url)).text();
  it("open at their new and old address, count once, and are copied once", async () => {
    const id = await chat(a), key = await old(a, id, "one");
    expect(await copyOldPictures(env)).toEqual({ copied: 1, missing: 0 });
    const [output] = (await messages(a, id))[0].outputs!;
    expect(output).toEqual({ id: "one", type: "image", url: `/api/assets/${sessionRoot(a.id, id)}moved/asset-one.jpg`, prompt: "about /sessions/ of old" });
    expect([await text(a, output.url), await text(a, `/api/assets/${key}`)]).toEqual(["one", "one"]);
    expect(await copyOldPictures(env)).toEqual({ copied: 0, missing: 0 });
    // Three bytes, not six.
    await requireStorageRoom({ BUCKET: env.BUCKET, DB: env.DB, ACCOUNT_STORAGE_LIMIT_BYTES: "3" }, a.id, 0);
  });

  it("go on where a run stopped", async () => {
    const id = await chat(a);
    for (const name of ["one", "two", "three"]) await old(a, id, name);
    vi.spyOn(env.BUCKET, "put").mockRejectedValueOnce(new Error("stopped"));
    expect((await copyOldPictures(env, 2)).copied).toBe(1);
    // Stopped after the copy and before the message was changed.
    const DB = Object.assign(Object.create(env.DB), { prepare: (sql: string) => { if (sql.startsWith("UPDATE")) throw new Error("stopped"); return env.DB.prepare(sql); } }) as D1Database;
    expect((await copyOldPictures({ BUCKET: env.BUCKET, DB })).copied).toBe(0);
    expect((await copyOldPictures(env)).copied).toBe(2);
    const urls = (await messages(a, id)).flatMap((m) => m.outputs!.map((o) => o.url));
    expect((await Promise.all(urls.map((u) => text(a, u)))).sort()).toEqual(["one", "three", "two"]);
    expect(await under(sessionRoot(a.id, id))).toHaveLength(3);
  });

  it("do not undo a change that was made to the message meanwhile, and are not left behind by a deleted chat", async () => {
    const id = await chat(a), put = env.BUCKET.put.bind(env.BUCKET), changed = JSON.stringify([]);
    await old(a, id, "one");
    const during = (act: () => Promise<unknown>) => vi.spyOn(env.BUCKET, "put").mockImplementationOnce((async (...args: Parameters<typeof put>) => { const made = await put(...args); await act(); return made; }) as never);
    during(() => env.DB.prepare("UPDATE chat_messages SET outputs = ? WHERE id = 'm-one'").bind(changed).run());
    expect((await copyOldPictures(env)).copied).toBe(0);
    expect(await env.DB.prepare("SELECT outputs FROM chat_messages WHERE id = 'm-one'").first("outputs")).toBe(changed);
    await old(a, id, "two");
    during(() => requestAs(a, `/api/chats/${id}`, { method: "DELETE" }));
    await copyOldPictures(env);
    expect(await under(sessionRoot(a.id, id))).toEqual([]);
  });

  it("are left as they are when the file is gone, belongs to someone else, or the record cannot be read", async () => {
    const id = await chat(a), theirs = await old(b, await chat(b), "theirs");
    await old(a, id, "lost", false);
    for (const [name, value] of [["foreign", JSON.stringify([{ id: "f", type: "image", url: `/api/assets/${theirs}`, prompt: "" }])], ["broken", "{"], ["odd", "[1,null]"]])
      await env.DB.prepare("INSERT INTO chat_messages (id, chat_id, project_id, user_id, role, content, outputs, created_at) VALUES (?, ?, ?, ?, 'assistant', 'made', ?, '2025')").bind(name, id, project[a.id], a.id, value).run();
    expect(await copyOldPictures(env)).toEqual({ copied: 1, missing: 1 });
    expect(await copyOldPictures(env)).toEqual({ copied: 0, missing: 0 });
    expect(await under(userRoot(a.id))).toEqual([]);
    // Nor does deleting the chat reach the other person's file.
    expect((await requestAs(a, `/api/chats/${id}`, { method: "DELETE" })).status).toBe(204);
    expect(await env.BUCKET.head(theirs)).not.toBeNull();
  });
});

describe("a work session", () => {
  const open = async (u: TestUser) => (await store.create(u.id, { id: await workSessionId(u.id, crypto.randomUUID()), projectId: project[u.id], sceneId: scene[u.id], title: "x" })).id;
  it("is deleted with its whole folder, also what no message names, and again after a stop", async () => {
    const [id, other] = [await open(a), await open(a)];
    for (const s of [id, other]) await env.BUCKET.put(`${sessionRoot(a.id, s)}loose.jpg`, "x");
    vi.spyOn(env.BUCKET, "delete").mockRejectedValueOnce(new Error("stopped"));
    expect((await requestAs(a, `/api/sessions/${id}`, { method: "DELETE" })).status).toBe(500);
    const res = await requestAs(a, `/api/sessions/${id}`, { method: "DELETE" });
    expect(await res.json()).toMatchObject({ deleted: { removed: { files: 1 } } });
    expect([await under(sessionRoot(a.id, id)), await under(sessionRoot(a.id, other))]).toEqual([[], [`${sessionRoot(a.id, other)}loose.jpg`]]);
  });

  it("leaves a file that a scene still uses, and does not count it as removed; one only its own job used goes", async () => {
    const id = await open(a), [used, asked] = ["used", "asked"].map((n) => `${sessionRoot(a.id, id)}${n}.jpg`);
    for (const key of [used, asked]) await env.BUCKET.put(key, "x");
    await env.DB.batch([
      env.DB.prepare("UPDATE scenes SET graph = json_set(graph, '$.settings.one', ?) WHERE id = ?").bind(used, scene[a.id]),
      env.DB.prepare("INSERT INTO generation_jobs (id, user_id, status, prompt, request_json, session_id) VALUES ('job-its', ?, 'succeeded', 'x', ?, ?)").bind(a.id, JSON.stringify({ image: asked }), id),
    ]);
    expect(await (await requestAs(a, `/api/sessions/${id}`, { method: "DELETE" })).json()).toMatchObject({ deleted: { removed: { files: 1 } } });
    expect(await under(sessionRoot(a.id, id))).toEqual([used]);
  });

  it("does not keep a file because of a scene that goes with the same project", async () => {
    const id = await open(a), used = `${sessionRoot(a.id, id)}used.jpg`;
    await env.BUCKET.put(used, "x");
    await env.DB.prepare("UPDATE scenes SET graph = json_set(graph, '$.settings.one', ?) WHERE id = ?").bind(used, scene[a.id]).run();
    await store.removeProject(project[a.id], (files) => env.BUCKET.delete(files));
    expect(await env.BUCKET.head(used)).toBeNull();
  });

  it("takes a file along that arrives while it is being deleted", async () => {
    const id = await open(a), late = `${sessionRoot(a.id, id)}late.jpg`;
    await env.BUCKET.put(`${sessionRoot(a.id, id)}first.jpg`, "x");
    await store.delete(a.id, id, async (files) => { if (files.some((f) => f.endsWith("first.jpg"))) await env.BUCKET.put(late, "x"); await env.BUCKET.delete(files); });
    expect(await under(sessionRoot(a.id, id))).toEqual([]);
  });

  it("must be the person's own for a job, and a job stops when it is deleted", async () => {
    Object.assign(env, { MESHY_API_KEY: "synthetic" });
    vi.spyOn(env.GENERATION_QUEUE, "send").mockResolvedValue(undefined as never);
    const [mine, theirs] = [await open(a), await open(b)], put = vi.spyOn(env.GENERATION_JOB, "get");
    const job = (sessionId: string) => insertJob(env, { userId: a.id, projectId: project[a.id], request: { kind: "prompt", provider: "meshy", userId: a.id, prompt: "x", sessionId } });
    const old = await chat(a);
    for (const wrong of [theirs, "never", old]) await expect(job(wrong)).rejects.toMatchObject({ status: 404 });
    // Refused before anything is registered or written.
    expect([put.mock.calls.length, await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first("n")]).toEqual([0, 0]);
    const { id: jobId } = await job(mine), source = { jobId, userId: a.id, kind: "prompt" };
    expect(env.GENERATION_QUEUE.send).toHaveBeenCalledWith(expect.objectContaining({ jobId, sessionId: mine }));
    await assertJobSource(env, source);
    await store.delete(a.id, mine, async () => {});
    await expect(assertJobSource(env, source)).rejects.toMatchObject({ status: 409 });
  });
});
