/** #548: deletions and revocations are recorded where a database restore cannot reach them. */
import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";
import { DELETED_DAYS } from "../../shared/schema";
import { sweepDeleted } from "../services/deletions";
import { revokeGrant } from "../services/oauth";
import { revokeAdmin } from "../services/admin/grants";
import { sweepRevocations } from "../services/withdrawals";
import { COVERAGE_OBJECT, type WithdrawalLog } from "../durable/WithdrawalLog";
import { WITHDRAWAL_RETENTION_DAYS } from "../../shared/withdrawal-history";

const HOUR = 3_600_000, DAY = 24 * HOUR;
let user: TestUser;
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("record@example.test");
  env.WITHDRAWAL_RECORD = "on";
});
afterEach(() => { env.WITHDRAWAL_RECORD = "off"; vi.restoreAllMocks(); vi.useRealTimers(); });

const log = (name = user.id) => env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(name));
const brief = async (name = user.id) => (await log(name).history()).entries
  .map(e => `${e.sequence} ${e.change} ${e.kind} ${e.id}${e.settledAt ? "" : " unconfirmed"}`);
const down = () => vi.spyOn(env.WITHDRAWAL_LOG, "get").mockImplementation(() => { throw new Error("unavailable"); });
async function ok<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}
const del = (path: string) => requestAs(user, path, { method: "DELETE" });
/** A project or scene is hidden first, and deleted for good, and recorded, by the sweep 30 days later (#353). */
const waits = (kind: string) => kind === "scene" || kind === "project";
const sweep = () => sweepDeleted(env, Date.now() + (DELETED_DAYS + 1) * DAY);
const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const upload = async (project: string) => (await ok<{ id: string }>(await requestAs(user, `/api/projects/${project}/files`, {
  method: "POST", headers: { "Content-Type": "image/png", "X-Filename": "a.png" }, body: bytes,
}))).id;
const token = async () => (await ok<{ id: string }>(await requestAs(user, "/api/tokens", json("POST", { label: "tool", clientKind: "blender" })))).id;
const revokedAt = (id: string) => env.DB.prepare("SELECT revoked_at FROM api_tokens WHERE id = ?").bind(id).first("revoked_at");

/** One of everything a user can delete or revoke, with the request that does it. */
async function everything() {
  const scene = await createScene(user), project = scene.projectId;
  const second = await ok<{ id: string }>(await requestAs(user, `/api/projects/${project}/scenes`, json("POST", { title: "Second" })));
  const take = await ok<{ id: string }>(await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Take" })));
  const link = await ok<{ link: { id: string } }>(await requestAs(user, `/api/scenes/${scene.id}/review-links`, json("POST", { access: "view", takeId: take.id })));
  const chat = await ok<{ id: string }>(await requestAs(user, `/api/projects/${project}/chats`, json("POST", { title: "Chat" })));
  const task = await ok<{ id: string }>(await requestAs(user, "/api/tasks", json("POST", { title: "Task" })));
  const file = await upload(project);
  return [
    { kind: "file", id: file, path: `/api/projects/${project}/files/${file}` },
    { kind: "chat", id: chat.id, path: `/api/chats/${chat.id}` },
    { kind: "task", id: task.id, path: `/api/tasks/${task.id}` },
    { kind: "review-link", id: link.link.id, path: `/api/review-links/${link.link.id}` },
    { kind: "api-token", id: await token(), path: "" },
    { kind: "scene", id: second.id, path: `/api/scenes/${second.id}` },
    { kind: "project", id: project, path: `/api/projects/${project}` },
  ].map(x => x.path ? x : { ...x, path: `/api/tokens/${x.id}` });
}

it("records each deletion and revocation once, in order, with ids and times only", async () => {
  const things = await everything();
  for (const [i, { kind, path }] of things.entries()) {
    expect((await del(path)).status, path).toBe(204);
    if (!waits(kind)) continue;
    expect(await brief(), `${kind} can still be restored`).toHaveLength(i);
    expect(await sweep()).toEqual({ deleted: 1, failed: 0 });
  }
  expect(await brief()).toEqual(things.map((t, i) => `${i + 1} withdrawn ${t.kind} ${t.id}`));
  const history = await log().history();
  expect([history.through, history.prunedThrough]).toEqual([things.length, 0]);
  const project = things.at(-1)!.id;
  expect(history.entries.filter(e => e.projectId).map(e => [e.kind, e.projectId])).toEqual([["file", project], ["scene", project]]);
  for (const e of history.entries)
    expect(Object.keys(e).filter(k => k !== "projectId").sort()).toEqual(["askedAt", "change", "id", "kind", "sequence", "settledAt"]);
  // Deleting again finds nothing and records nothing.
  for (const { path } of things) expect((await del(path)).status, path).toBe(404);
  expect((await log().history()).through).toBe(things.length);
});

it("a scene or project that is restored is never recorded, and a project's entry covers its scenes", async () => {
  const { id, projectId } = await createScene(user);
  for (const [kind, target] of [["scenes", id], ["projects", projectId]]) {
    expect((await del(`/api/${kind}/${target}`)).status).toBe(204);
    expect((await requestAs(user, `/api/deleted/${kind}/${target}/restore`, { method: "POST" })).ok).toBe(true);
  }
  expect(await sweep()).toEqual({ deleted: 0, failed: 0 });
  expect(await brief()).toEqual([]);
  expect((await del(`/api/projects/${projectId}`)).status).toBe(204);
  expect(await sweep()).toEqual({ deleted: 1, failed: 0 });
  expect(await brief()).toEqual([`1 withdrawn project ${projectId}`]);
});

it("records nothing while switched off, and everything still deletes", async () => {
  env.WITHDRAWAL_RECORD = "off";
  const get = vi.spyOn(env.WITHDRAWAL_LOG, "get");
  for (const { path } of await everything()) expect((await del(path)).status, path).toBe(204);
  expect(await sweep()).toMatchObject({ failed: 0 });
  expect(get).not.toHaveBeenCalled();
});

it("another user's id is refused before anything is recorded", async () => {
  const things = await everything(), other = await registerUser("other@example.test");
  for (const { path } of things)
    expect((await requestAs(other, path, { method: "DELETE" })).status, path).toBe(404);
  expect(await brief(other.id)).toEqual([]);
  expect(await brief()).toEqual([]);
});

describe("when the record is unavailable", () => {
  it("refuses deletions and leaves the thing in place, but lets revocations through", async () => {
    for (const { kind, path, id } of await everything()) {
      const spy = down(), quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      const revoking = kind === "api-token" || kind === "review-link";
      expect((await del(path)).status, path).toBe(revoking || waits(kind) ? 204 : 503);
      // Hiding needs no record. Deleting for good does, so it waits for the next sweep.
      if (waits(kind)) expect(await sweep()).toEqual({ deleted: 0, failed: 1 });
      spy.mockRestore(); quiet.mockRestore();
      if (kind === "api-token") expect(await revokedAt(id)).not.toBeNull();
      // Everything refused is still there to delete.
      if (waits(kind)) expect(await sweep()).toEqual({ deleted: 1, failed: 0 });
      else if (!revoking) expect((await del(path)).status, path).toBe(204);
    }
  });

  it("the hourly sweep records the revocations it missed, once", async () => {
    const id = await token(), spy = down();
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await del(`/api/tokens/${id}`)).status).toBe(204);
    spy.mockRestore();
    expect(await brief()).toEqual([]);
    await sweepRevocations(env, Date.now());
    await sweepRevocations(env, Date.now());
    expect(await brief()).toEqual([`1 withdrawn api-token ${id}`]);
  });
});

it("a deletion that fails stays unconfirmed, and its retry confirms the same entry", async () => {
  const scene = await createScene(user), id = await upload(scene.projectId), path = `/api/projects/${scene.projectId}/files/${id}`;
  vi.spyOn(console, "error").mockImplementation(() => {});
  const broken = vi.spyOn(env.BUCKET, "delete").mockRejectedValue(new Error("storage"));
  expect((await del(path)).status).toBe(500);
  broken.mockRestore();
  expect(await brief()).toEqual([`1 withdrawn file ${id} unconfirmed`]);
  expect((await del(path)).status).toBe(204);
  expect(await brief()).toEqual([`1 withdrawn file ${id}`]);
});

it("the same file uploaded again is recorded as returned, in that project only", async () => {
  const a = (await createScene(user)).projectId, b = (await createScene(user)).projectId;
  const id = await upload(a);
  expect(await upload(b)).toBe(id);
  expect((await del(`/api/projects/${a}/files/${id}`)).status).toBe(204);
  await upload(b);
  expect(await brief()).toEqual([`1 withdrawn file ${id}`]);
  await upload(a);
  await upload(a);
  expect(await brief()).toEqual([`1 withdrawn file ${id}`, `2 returned file ${id}`]);
  expect((await del(`/api/projects/${a}/files/${id}`)).status).toBe(204);
  expect((await brief()).at(-1)).toBe(`3 withdrawn file ${id}`);
});

it("an upload that fails leaves the return unconfirmed, until a retry stores the file or it is deleted", async () => {
  const project = (await createScene(user)).projectId, id = await upload(project), path = `/api/projects/${project}/files/${id}`;
  await del(path);
  // Refused for lack of space, so it was never about to return.
  env.ACCOUNT_STORAGE_LIMIT_BYTES = "1";
  try { await expect(upload(project)).rejects.toThrow("413"); } finally { delete env.ACCOUNT_STORAGE_LIMIT_BYTES; }
  expect(await brief()).toEqual([`1 withdrawn file ${id}`]);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const broken = vi.spyOn(env.BUCKET, "put").mockRejectedValue(new Error("storage"));
  await expect(upload(project)).rejects.toThrow("500");
  await expect(upload(project)).rejects.toThrow("500");
  broken.mockRestore();
  expect(await brief()).toEqual([`1 withdrawn file ${id}`, `2 returned file ${id} unconfirmed`]);
  await upload(project);
  expect(await brief()).toEqual([`1 withdrawn file ${id}`, `2 returned file ${id}`]);

  // Stored, but the confirmation was lost: a later deletion settles what came before it.
  await del(path);
  await runInDurableObject(log(user.id), (_: WithdrawalLog, state) => {
    state.storage.sql.exec("INSERT INTO entries SELECT 4, kind, id, project_id, 'returned', asked_at, NULL FROM entries WHERE seq = 3");
    state.storage.sql.exec("UPDATE state SET value = '4' WHERE key = 'through'");
  });
  await log(user.id).ask({ kind: "file", id, projectId: project });
  expect((await brief()).slice(3)).toEqual([`4 returned file ${id}`, `5 withdrawn file ${id} unconfirmed`]);
});

it("a connected app's grant is recorded wherever it is ended", async () => {
  const id = await token();
  await revokeGrant(env, id);
  await revokeGrant(env, id);
  expect(await brief()).toEqual([`1 withdrawn api-token ${id}`]);
});

it("records admin access that is taken away, against the person who had it", async () => {
  const other = await registerUser("admin@example.test");
  for (const [who, sub] of [[user, "sub-1"], [other, "sub-2"]] as const)
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET google_id = ? WHERE id = ?").bind(sub, who.id),
      env.DB.prepare("INSERT INTO admin_grants (id, user_id, google_sub, granted_by, granted_at, reason) VALUES (?, ?, ?, ?, ?, 'test')")
        .bind(`grant-${sub}`, who.id, sub, who === user ? null : user.id, new Date().toISOString()),
    ]);
  await revokeAdmin(env, { userId: user.id, googleSub: "sub-1", correlationId: "c" } as Parameters<typeof revokeAdmin>[1], other.id, "left");
  expect(await brief(other.id)).toEqual(["1 withdrawn admin-grant grant-sub-2"]);
  expect(await brief()).toEqual([]);
});

it("keeps the record when the database goes back to an earlier state", async () => {
  const id = await token();
  const before = (await env.DB.prepare("SELECT * FROM api_tokens WHERE id = ?").bind(id).first<Record<string, string | null>>())!;
  expect((await del(`/api/tokens/${id}`)).status).toBe(204);
  await env.DB.prepare("DELETE FROM api_tokens WHERE id = ?").bind(id).run();
  await env.DB.prepare(`INSERT INTO api_tokens (${Object.keys(before).join(",")}) VALUES (${Object.keys(before).map(() => "?").join(",")})`)
    .bind(...Object.values(before)).run();
  expect(await revokedAt(id)).toBeNull();
  expect(await brief()).toEqual([`1 withdrawn api-token ${id}`]);
});

it("drops old entries from the front only, never past an unconfirmed one", async () => {
  const age = (seq: number) => runInDurableObject(log(), (_: WithdrawalLog, state) => {
    const old = new Date(Date.now() - (WITHDRAWAL_RETENTION_DAYS + 1) * DAY).toISOString();
    state.storage.sql.exec("UPDATE entries SET asked_at = ?1, settled_at = CASE WHEN settled_at IS NULL THEN NULL ELSE ?1 END WHERE seq = ?2", old, seq);
  });
  const done = (id: string) => log().withdrawn([{ kind: "task", id }]);
  await done("a"); await done("b");
  const open = await log().ask({ kind: "task", id: "c" });
  await done("d");
  for (const seq of [1, 2, 3, 4]) await age(seq);
  await done("e");
  let history = await log().history();
  expect([history.entries.map(e => e.sequence), history.prunedThrough, history.through]).toEqual([[3, 4, 5], 2, 5]);
  await log().settle(open);
  await done("f");
  history = await log().history();
  expect([history.entries.map(e => e.sequence), history.prunedThrough, history.through]).toEqual([[3, 4, 5, 6], 2, 6]);
});

it("a sweep that finds more than it can record fails, and does not claim to cover them", async () => {
  const start = Date.now(), covered = () => log(COVERAGE_OBJECT).covered();
  await sweepRevocations(env, start);
  const before = await covered();
  await env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1001)
    INSERT INTO api_tokens (id, user_id, token_hash, label, client_kind, revoked_at) SELECT 'bulk-' || i, ?, 'hash-' || i, 'bulk', 'other', ? FROM n`)
    .bind(user.id, new Date(start).toISOString()).run();
  await expect(sweepRevocations(env, start + HOUR)).rejects.toThrow("Too many");
  expect(await covered()).toEqual(before);
});

it("coverage starts when recording does, survives a short outage, and ends when recording stops", async () => {
  const start = Date.parse("2027-01-01T00:17:00Z"), iso = (ms: number) => new Date(ms).toISOString();
  const cover = (ms: number) => sweepRevocations(env, ms).then(() =>
    runInDurableObject(log(COVERAGE_OBJECT), (_: WithdrawalLog, state) => state.storage.sql.exec<{ value: string }>("SELECT value FROM state WHERE key = 'since'").toArray()[0]?.value ?? null));
  env.WITHDRAWAL_RECORD = "off";
  expect(await cover(start - HOUR)).toBeNull();
  env.WITHDRAWAL_RECORD = "on";
  expect(await cover(start)).toBe(iso(start));
  expect(await cover(start + 2 * DAY)).toBe(iso(start));
  expect(await cover(start + 4 * DAY + HOUR)).toBe(iso(start + 4 * DAY + HOUR));
  env.WITHDRAWAL_RECORD = "off";
  expect(await cover(start + 5 * DAY)).toBeNull();
});
