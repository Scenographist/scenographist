/** The real session storage (#1405): the rows in D1 and the WorkSession objects, against the shared rules and on their own. */
import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkSession } from "../durable/WorkSession";
import { WorkSessions, workSessionId } from "../services/sessions";
import { createScene } from "./scene-fixtures";
import { expireDeleted, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { sessionContract } from "./session-contract";
import { DELETED_DAYS } from "../../shared/schema";
import { sweepDeleted } from "../services/deletions";

const store = new WorkSessions(env), at = "2026-01-01T00:00:00.000Z";
const run = (query: string, ...values: unknown[]) => env.DB.prepare(query).bind(...values).run();
const rows = async () => (await env.DB.prepare("SELECT * FROM project_chats").all<Record<string, string | number | null>>()).results;
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

sessionContract("D1 and Durable Objects", async () => {
  await resetDatabase();
  const [a, b, projectA, projectA2, projectB, sceneA] = ["a", "b", "project-a", "project-a2", "project-b", "scene-a"].map((name) => `${name}-${crypto.randomUUID()}`);
  for (const user of [a, b]) await run("INSERT INTO users (id, email) VALUES (?, ?)", user, `${user}@example.test`);
  for (const [project, owner] of [[projectA, a], [projectA2, a], [projectB, b]])
    await run("INSERT INTO projects (id, user_id, title, category, chat_type, created_at, updated_at) VALUES (?, ?, 'Project', 'stage-design', 'concept', ?, ?)", project, owner, at, at);
  await run(`INSERT INTO scenes (id, user_id, project_id, title, discipline, bounds, graph, revision, created_at, updated_at)
    VALUES (?, ?, ?, 'Scene', 'stage', '{}', '{}', 0, ?, ?)`, sceneA, a, projectA, at, at);
  return {
    store, a, b, projectA, projectA2, projectB, sceneA,
    later: (ms) => { vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms }); },
    forget: async (owner, project) => { await run("DELETE FROM projects WHERE id = ? AND user_id = ?", project, owner); },
    loseScene: async (owner, project, scene) => { await run("UPDATE scenes SET deleted_at = ? WHERE id = ? AND project_id = ? AND user_id = ?", at, scene, project, owner); },
    handOver: async (from, to, project) => { await run("UPDATE projects SET user_id = ? WHERE id = ? AND user_id = ?", to, project, from); },
    backup: async () => {
      const saved = await rows();
      return async () => {
        await run("DELETE FROM project_chats");
        for (const row of saved) await run(`INSERT INTO project_chats (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`, ...Object.values(row));
      };
    },
  };
});

describe("the two parts of a work session", () => {
  let user: TestUser, projectId: string, sceneId: string;
  const MARK = "private marker";
  const object = (id: string, owner = user.id) => env.WORK_SESSION.get(env.WORK_SESSION.idFromName(`${owner}/${id}`));
  /** Everything an object holds, as text. */
  const held = (id: string, owner?: string) => runInDurableObject(object(id, owner), (_: WorkSession, state) => {
    const { sql } = state.storage;
    const tables = sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray();
    return JSON.stringify(tables.map(({ name }) => sql.exec(`SELECT * FROM ${name}`).toArray()));
  });
  const make = async (title = "The reveal", project = projectId, scene: string | null = sceneId) => {
    const { id } = await store.create(user.id, { id: await workSessionId(user.id, crypto.randomUUID()), projectId: project, sceneId: scene, title });
    await store.note(user.id, id, { id: "m-1", role: "user", text: MARK, refs: [] });
    return id;
  };
  const withFile = async (id: string, file: string) => {
    const operationId = crypto.randomUUID();
    await env.BUCKET.put(file, "x");
    await store.begin(user.id, id, { operationId, kind: "job", startedAt: at }, { id: "m-2", role: "user", text: MARK, refs: [] });
    await store.finish(user.id, id, operationId, { outcome: "succeeded", message: { id: "m-3", role: "assistant", text: MARK, refs: [], files: [file] }, usage: {} });
  };
  beforeEach(async () => {
    await resetDatabase();
    user = await registerUser("sessions@example.test");
    ({ id: sceneId, projectId } = await createScene(user));
  });

  it("makes one id from one request, and another for another person", async () => {
    const operation = crypto.randomUUID();
    expect(await workSessionId(user.id, operation)).toBe(await workSessionId(user.id, operation));
    expect(await workSessionId("someone", operation)).not.toBe(await workSessionId(user.id, operation));
    expect(await workSessionId(user.id, operation)).toMatch(/^session-[0-9a-f]{32}$/);
  });

  it("keeps the conversation out of the database", async () => {
    const id = await make();
    expect(JSON.stringify(await rows())).not.toContain(MARK);
    expect(await held(id)).toContain(MARK);
  });

  it("finishes a creation that stopped half way, and shows nothing until then", async () => {
    const input = { id: "stopped", projectId, sceneId, title: "Stopped" };
    const down = vi.spyOn(env.WORK_SESSION, "get").mockImplementationOnce(() => { throw new Error("unavailable"); });
    await expect(store.create(user.id, input)).rejects.toThrow("unavailable");
    down.mockRestore();
    expect(await store.list(user.id, null, "active")).toEqual([]);
    await expect(store.get(user.id, "stopped")).rejects.toMatchObject({ problem: "not-found" });
    await expect(store.create(user.id, { ...input, title: "Other" })).rejects.toMatchObject({ problem: "conflict" });
    await store.create(user.id, input);
    expect((await store.list(user.id, null, "active")).map((s) => s.id)).toEqual(["stopped"]);
  });

  it("gives a session back its row when it is asked for again after a database restore", async () => {
    const input = { id: "lost", projectId, sceneId, title: "Lost" };
    const { createdAt } = await store.create(user.id, input);
    await store.archive(user.id, "lost");
    await run("DELETE FROM project_chats");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 86_400_000 });
    await store.create(user.id, input);
    expect(await store.list(user.id, null, "active")).toEqual([]);
    expect((await store.list(user.id, null, "archived")).map((s) => [s.id, s.createdAt])).toEqual([["lost", createdAt]]);
  });

  it("keeps a change when only its row cannot follow, says nothing private, and puts the row right later", async () => {
    const id = await make(), logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const prepare = env.DB.prepare.bind(env.DB);
    const broken = new WorkSessions({ ...env, DB: { prepare: (query: string) => prepare(query.startsWith("UPDATE") ? "UPDATE missing SET state = ?1, waiting = ?2, updated_at = ?3 WHERE id = ?4" : query) } as D1Database });
    await broken.archive(user.id, id);
    expect(logged.mock.calls).toEqual([["A work session's row was not updated"]]);
    expect(await store.list(user.id, null, "archived")).toEqual([]);
    expect(await store.get(user.id, id)).toMatchObject({ state: "archived" });
    expect((await store.list(user.id, null, "archived")).map((s) => s.id)).toEqual([id]);
  });

  it("lets a job end while its project is recently deleted, so the restored session is not busy", async () => {
    const id = await make(), operationId = crypto.randomUUID();
    await store.begin(user.id, id, { operationId, kind: "job", startedAt: at }, { id: "m-2", role: "user", text: MARK, refs: [] });
    expect((await requestAs(user, `/api/projects/${projectId}`, { method: "DELETE" })).status).toBe(204);
    expect(await store.finish(user.id, id, operationId, { outcome: "cancelled" })).toBe(false);
    expect((await requestAs(user, `/api/deleted/projects/${projectId}/restore`, { method: "POST" })).status).toBe(204);
    expect(await store.archive(user.id, id)).toMatchObject({ state: "archived", running: [] });
  });

  it("finishes a deletion that stopped after any step", async () => {
    for (const stop of ["the mark", "the conversation", "the row"]) {
      const id = await make(), file = `users/${user.id}/sessions/${id}/a.png`;
      await withFile(id, file);
      const get = env.WORK_SESSION.get.bind(env.WORK_SESSION), prepare = env.DB.prepare.bind(env.DB);
      let calls = 0;
      const failing = new WorkSessions({
        BUCKET: env.BUCKET,
        DB: { prepare: (query: string) => { if (stop === "the row" && query.startsWith("DELETE")) throw new Error("stopped"); return prepare(query); } } as D1Database,
        WORK_SESSION: Object.assign(Object.create(env.WORK_SESSION), {
          idFromName: (name: string) => env.WORK_SESSION.idFromName(name),
          get: (name: DurableObjectId) => { if (++calls === { "the mark": 1, "the conversation": 2, "the row": 0 }[stop]) throw new Error("stopped"); return get(name); },
        }),
      });
      await expect(failing.remove(user.id, id), stop).rejects.toThrow("stopped");
      expect(await rows(), stop).toHaveLength(1);
      expect(await store.remove(user.id, id), stop).toEqual([file]);
      expect(await rows(), stop).toEqual([]);
      expect(await held(id), stop).not.toContain(MARK);
    }
  });

  it("writes nothing for a session that was never there", async () => {
    await expect(store.remove(user.id, "never")).rejects.toMatchObject({ problem: "not-found" });
    expect(await held("never")).toBe("[]");
  });

  it("clears every session before its project is deleted for good, whoever owns it", async () => {
    const second = (await createScene(user)).projectId, kept = await make("Kept", second, null);
    const one = await make(), two = await make("Archived", projectId, null), file = `users/${user.id}/sessions/${one}/a.png`;
    await withFile(one, file);
    await store.archive(user.id, two);
    const other = await registerUser("other@example.test");
    await run("INSERT INTO project_chats (id, project_id, user_id, title, created_at, updated_at, origin) VALUES ('theirs', ?, ?, 'Theirs', ?, ?, 'new')", projectId, other.id, at, at);
    await env.WORK_SESSION.get(env.WORK_SESSION.idFromName(`${other.id}/theirs`)).make(other.id, { ...(await store.get(user.id, two)), id: "theirs", title: MARK }, []);

    expect((await requestAs(user, `/api/projects/${projectId}`, { method: "DELETE" })).status).toBe(204);
    // Recently deleted: closed, and nothing is lost yet.
    await expect(store.get(user.id, one)).rejects.toMatchObject({ problem: "not-found" });
    expect(await held(one)).toContain(MARK);

    // Stopped part way, the next hourly run finishes it.
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(env.BUCKET, "delete").mockRejectedValueOnce(new Error("storage"));
    expect(await sweepDeleted(env, Date.now() + (DELETED_DAYS + 1) * 86_400_000)).toEqual({ deleted: 0, failed: 1 });
    expect((await rows()).map((r) => r.id)).toContain(one);
    await expireDeleted();

    for (const [id, owner] of [[one, user.id], [two, user.id], ["theirs", other.id]]) expect(await held(id, owner), id).not.toContain(MARK);
    expect(await env.BUCKET.get(file)).toBeNull();
    expect((await rows()).map((r) => r.id)).toEqual([kept]);
    expect(await held(kept)).toContain(MARK);
  });

  it("stays when its scene is deleted for good, and no longer names it", async () => {
    const id = await make();
    expect((await requestAs(user, `/api/scenes/${sceneId}`, { method: "DELETE" })).status).toBe(204);
    expect(await store.get(user.id, id)).toMatchObject({ sceneId });
    await expireDeleted();
    expect(await store.get(user.id, id)).toMatchObject({ sceneId: null });
    expect(await store.list(user.id, null, "active")).toMatchObject([{ id, sceneId: null }]);
    expect(await store.messages(user.id, id, { limit: 5 })).toHaveLength(1);
  });

  it("keeps the old chat routes to old chats", async () => {
    const id = await make();
    // As the earlier Worker writes and reads a chat: it knows none of the new columns.
    await run("INSERT INTO project_chats (id, project_id, user_id, title, created_at, updated_at) VALUES ('old', ?, ?, 'Old chat', ?, ?)", projectId, user.id, at, at);
    expect(await (await requestAs(user, `/api/projects/${projectId}/chats`)).json()).toMatchObject([{ id: "old", title: "Old chat" }]);
    expect((await store.list(user.id, projectId, "active")).map((s) => s.id)).toEqual([id]);
    const calls: [string, RequestInit][] = [["/messages", {}], ["/messages", json("POST", { content: "x" })], ["", json("PATCH", { title: "x" })], ["", { method: "DELETE" }]];
    const before = await rows();
    for (const [path, init] of calls) expect((await requestAs(user, `/api/chats/${id}${path}`, init)).status, `${init.method} ${path}`).toBe(404);
    expect(await rows()).toEqual(before);
    expect((await requestAs(user, "/api/chats/old", json("PATCH", { title: "Renamed" }))).status).toBe(200);
    for (const call of [store.get(user.id, "old"), store.remove(user.id, "old")]) await expect(call).rejects.toMatchObject({ problem: "not-found" });
  });

  it("finishes a deletion that stopped at any step, without being asked again", async () => {
    for (const step of ["object", "files", "row"] as const) {
      const id = await make(), file = `users/${user.id}/sessions/${id}/a.png`;
      await withFile(id, file);
      await store.pin(user.id, id, { id: "pin", text: MARK });
      await store.record(user.id, id, { kind: "refusal", id: "refused", at, code: "ledger-marker", operationId: null });
      const removeFiles = (files: string[]) => (step === "files" ? Promise.reject(new Error("stopped")) : env.BUCKET.delete(files));
      const prepare = env.DB.prepare.bind(env.DB);
      const DB = { prepare: (query: string) => { if (step === "row" && query.startsWith("DELETE FROM project_chats")) throw new Error("stopped"); return prepare(query); } } as D1Database;
      const WORK_SESSION = step !== "object" ? env.WORK_SESSION : { idFromName: (name: string) => env.WORK_SESSION.idFromName(name), get: (at: DurableObjectId) => {
        const stub = env.WORK_SESSION.get(at);
        return { known: () => stub.known(), forget: (x: string) => stub.forget(x), erase: () => Promise.reject(new Error("stopped")) };
      } } as unknown as typeof env.WORK_SESSION;
      await expect(new WorkSessions({ ...env, DB, WORK_SESSION }).delete(user.id, id, removeFiles), step).rejects.toThrow("stopped");
      // It is gone for the person at once, whatever is left to do.
      await expect(store.get(user.id, id), step).rejects.toMatchObject({ problem: "not-found" });
      expect(await store.list(user.id, null, "active"), step).toEqual([]);
      expect((await rows()).map((r) => r.state), step).toEqual(["deleting"]);
      await sweepDeleted(env, Date.now());
      expect([await rows(), await env.BUCKET.head(file)], step).toEqual([[], null]);
      expect(await held(id), step).not.toContain(MARK);
      expect(await held(id), step).not.toMatch(/runs|ledger-marker/); // nor its turns and ledger
    }
  });

  it("does not bring a session back when a late write arrives during its deletion", async () => {
    const id = await make(), prepare = env.DB.prepare.bind(env.DB);
    await withFile(id, "late.png");
    let stopped = false;
    // The note is saved, and the deletion begins before the list follows it.
    const DB = { prepare: (query: string) => {
      const statement = prepare(query);
      if (stopped || !query.startsWith("UPDATE project_chats SET state = ?1")) return statement;
      stopped = true;
      return { bind: (...values: unknown[]) => ({ run: async () => {
        await expect(store.delete(user.id, id, () => Promise.reject(new Error("stopped")))).rejects.toThrow("stopped");
        return statement.bind(...values).run();
      } }) };
    } } as unknown as D1Database;
    await new WorkSessions({ ...env, DB }).note(user.id, id, { id: "late", role: "user", text: MARK, refs: [] });
    expect([stopped, (await rows()).map((r) => r.state), await held(id)]).toEqual([true, ["deleting"], expect.not.stringContaining(MARK)]);
  });
});
