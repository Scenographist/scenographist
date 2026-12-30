/** #363: private copies of uploads are counted, go with their project, and are swept when nothing needs them. */
import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import app from "../index";
import type { Env } from "../env";
import { stagedMediaKey } from "../services/project-quarantine";
import { stageProjectMediaVersion, verifyProjectMediaVersion } from "../services/project-media-versions";
import { sweepDeleted } from "../services/deletions";
import { DELETED_DAYS } from "../../shared/schema";
import { sweepQuarantine } from "../services/quarantine-sweep";
import { TEST_ORIGIN, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

const PDF = new TextEncoder().encode("%PDF-1.4 synthetic"), TYPE = "application/pdf", ID = "synthetic-scanner-1";
const HOUR = 3_600_000, DAY = 24 * HOUR;
const clean = { contentValid: true, clean: true, verifier: ID, detectedMediaType: TYPE };
let user: TestUser, projectId: string, scan: ReturnType<typeof vi.fn<() => Promise<Response>>>;

const withSettings = (extra: Partial<Record<keyof Env, unknown>>): Env =>
  Object.create(env, Object.fromEntries(Object.entries(extra).map(([k, value]) => [k, { value, enumerable: true }])));
const scanning = (extra: Partial<Record<keyof Env, unknown>> = {}) =>
  withSettings({ FILE_SCANNING: "required", FILE_SCANNER_ID: ID, FILE_SCANNER: { fetch: () => scan() }, ...extra });
const project = async (title: string, owner = user) => ((await (await requestAs(owner, "/api/projects",
  json("POST", { title, category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
const upload = async (as = scanning(), to = projectId, owner = user) => (await app.fetch(new Request(`${TEST_ORIGIN}/api/projects/${to}/files`, {
  method: "POST", body: PDF, headers: { Cookie: owner.cookie, "Content-Type": TYPE, "X-Filename": "a.pdf", "Content-Length": String(PDF.byteLength) } }), as)).status;
const copies = async () => (await env.BUCKET.list({ prefix: "quarantine/" })).objects.length;
const states = async () => (await env.DB.prepare("SELECT state FROM project_media_versions ORDER BY created_at").all<{ state: string }>()).results.map((r) => r.state);
const sweep = (after: number, days?: string) => sweepQuarantine(withSettings({ QUARANTINE_RETENTION_DAYS: days }), Date.now() + after);
/** Storage in which one kind of call fails for keys under a prefix. */
const broken = (method: "put" | "delete", prefix: string) => new Proxy(env.BUCKET, { get: (target, key) => {
  const real = target[key as keyof R2Bucket] as unknown;
  if (key !== method) return typeof real === "function" ? real.bind(target) : real;
  return (name: string, ...rest: unknown[]) => String(name).startsWith(prefix)
    ? Promise.reject(new Error("synthetic storage failure")) : (real as Function).call(target, name, ...rest);
} });
const quietly = async <T,>(run: () => Promise<T>) => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try { return await run(); } finally { logged.mockRestore(); }
};

beforeEach(async () => {
  await resetDatabase();
  for (const o of (await env.BUCKET.list()).objects) await env.BUCKET.delete(o.key);
  user = await registerUser("sweep@example.com");
  projectId = await project("A");
  scan = vi.fn(async () => Response.json(clean));
});

it.each([
  ["storing the file fails", "put", "users/", 500, 0],
  ["removing the copy fails", "delete", "quarantine/", 201, 1],
] as const)("takes the copy left when %s, but not while the upload may still be running", async (_name, method, prefix, status, files) => {
  expect(await quietly(() => upload(scanning({ BUCKET: broken(method, prefix) })))).toBe(status);
  expect(await copies()).toBe(1);
  expect(await sweep(HOUR / 2)).toMatchObject({ removed: 0, held: 1 });
  expect(await sweep(2 * HOUR)).toEqual({ removed: 1, held: 0, complete: true });
  expect(await copies()).toBe(0);
  expect((await env.BUCKET.list({ prefix: "users/" })).objects.length).toBe(files);
  // Sending it again still works, without a second scan.
  expect(await upload()).toBe(files ? 200 : 201);
  expect(scan).toHaveBeenCalledOnce();
});

it("removes every copy with its project, and no other project's", async () => {
  scan.mockImplementation(async () => Response.json({ ...clean, clean: false }));
  const other = await project("B");
  expect([await upload(), await upload(scanning(), other)]).toEqual([422, 422]);
  expect(await copies()).toBe(2);
  expect((await requestAs(user, `/api/projects/${projectId}`, { method: "DELETE" })).status).toBe(204);
  // It can still be restored (#353), so its refusal and copy stay until it is deleted for good.
  expect([await copies(), await states()]).toEqual([2, ["rejected", "rejected"]]);
  expect(await sweepDeleted(env, Date.now() + (DELETED_DAYS + 1) * DAY)).toEqual({ deleted: 1, failed: 0 });
  expect([await copies(), await states()]).toEqual([1, ["rejected"]]);
});

it("sweeps a copy whose project was deleted while it was being written", async () => {
  scan.mockImplementation(async () => Response.json({ ...clean, clean: false }));
  await upload();
  await env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(projectId).run();
  expect(await sweep(2 * HOUR)).toMatchObject({ removed: 1 });
});

it.each([undefined, "", "0", "-1", "7d", "1.5"])("keeps refused and unchecked copies when the retention is %j", async (days) => {
  scan.mockImplementation(async () => Response.json({ ...clean, clean: false }));
  await upload();
  expect(await sweep(5000 * DAY, days)).toMatchObject({ removed: 0, held: 1 });
});

it("removes a refused copy after the retention, and the same file stays refused", async () => {
  scan.mockImplementation(async () => Response.json({ ...clean, clean: false }));
  await upload();
  expect(await sweep(6 * DAY, "7")).toMatchObject({ removed: 0 });
  expect(await sweep(8 * DAY, "7")).toMatchObject({ removed: 1 });
  scan.mockImplementation(async () => Response.json(clean));
  expect(await upload()).toBe(422);
  expect([scan.mock.calls.length, await copies(), await states()]).toEqual([1, 0, ["rejected"]]);
});

it("removes nothing in read-only mode (#1329)", async () => {
  scan.mockImplementation(async () => Response.json({ ...clean, clean: false }));
  await upload();
  const tick = async () => {
    const ctx = createExecutionContext();
    app.scheduled(createScheduledController({ scheduledTime: new Date(Date.now() + 8 * DAY), cron: "17 * * * *" }), withSettings({ QUARANTINE_RETENTION_DAYS: "7" }), ctx);
    await waitOnExecutionContext(ctx);
    return copies();
  };
  await env.DB.prepare("INSERT INTO service_switches (name, scope, paused, changed_at, changed_by) VALUES ('changes', 'all', 1, ?, 'test')").bind(new Date().toISOString()).run();
  expect(await tick()).toBe(1);
  await env.DB.prepare("DELETE FROM service_switches").run();
  expect(await tick()).toBe(0);
});

it("forgets an upload that was never checked, so it can start again", async () => {
  scan.mockImplementation(async () => { throw new Error("synthetic outage"); });
  for (let i = 0; i < 4; i++) expect(await upload()).toBe(503);
  expect(scan).toHaveBeenCalledTimes(3);
  expect(await sweep(8 * DAY, "7")).toMatchObject({ removed: 1 });
  expect(await states()).toEqual([]);
  scan.mockImplementation(async () => Response.json(clean));
  expect(await upload()).toBe(201);
});

it("stages the bytes again when an unchecked copy has gone", async () => {
  scan.mockImplementation(async () => new Response("", { status: 500 }));
  expect(await upload()).toBe(503);
  for (const o of (await env.BUCKET.list({ prefix: "quarantine/" })).objects) await env.BUCKET.delete(o.key);
  scan.mockImplementation(async () => Response.json(clean));
  expect(await upload()).toBe(201);
});

it("does not forget an upload that is tried again while the sweep runs", async () => {
  scan.mockImplementation(async () => new Response("", { status: 500 }));
  await upload();
  let raced = false;
  const DB = new Proxy(env.DB, { get: (db, key) => {
    const real = db[key as keyof D1Database] as unknown;
    if (key !== "prepare") return typeof real === "function" ? real.bind(db) : real;
    return (sql: string) => {
      const statement = env.DB.prepare(sql);
      if (!sql.startsWith("DELETE FROM project_media_versions")) return statement;
      return { bind: (...args: unknown[]) => ({ run: async () => {
        raced = true;
        await env.DB.prepare("UPDATE project_media_versions SET updated_at = updated_at + ?").bind(5 * DAY).run();
        return statement.bind(...args).run();
      } }) };
    };
  } });
  expect(await sweepQuarantine(withSettings({ DB, QUARANTINE_RETENTION_DAYS: "7" }), Date.now() + 8 * DAY)).toMatchObject({ removed: 0, held: 1 });
  expect([raced, await copies(), await states()]).toEqual([true, 1, ["unavailable"]]);
});

it("never removes a released version that is only kept in quarantine", async () => {
  const policy = { version: "v1", verifier: ID, maxBytes: 1024, mediaTypes: [TYPE], timeoutMs: 2000 };
  const { version } = await stageProjectMediaVersion(env, { projectId, tenantId: user.id, sourceId: "panel", revision: "1" }, PDF, policy);
  expect((await verifyProjectMediaVersion(env, version, policy, { verify: async () => clean })).state).toBe("released");
  expect(await sweep(5000 * DAY, "1")).toMatchObject({ removed: 0, held: 1 });
  expect(await env.BUCKET.head(await stagedMediaKey(version))).not.toBeNull();
});

it("counts held copies towards the account's storage, but a repeated upload only once", async () => {
  const limit = (files: number) => scanning({ ACCOUNT_STORAGE_LIMIT_BYTES: String(PDF.byteLength * files) });
  scan.mockImplementation(async () => new Response("", { status: 500 }));
  expect(await upload(limit(1))).toBe(503);
  const other = await project("B");
  expect(await upload(limit(1), other)).toBe(413);
  // Another account has its own total.
  const stranger = await registerUser("stranger@example.com");
  expect(await upload(limit(1), await project("C", stranger), stranger)).toBe(503);
  scan.mockImplementation(async () => Response.json(clean));
  expect(await upload(limit(1))).toBe(201);
});

it("runs with the hourly job, also while scanning is off", async () => {
  scan.mockImplementation(async () => Response.json({ ...clean, clean: false }));
  await upload();
  const waiting: Promise<unknown>[] = [];
  await app.scheduled({ scheduledTime: Date.now() + 8 * DAY, cron: "17 * * * *", noRetry() {} } as ScheduledController,
    withSettings({ QUARANTINE_RETENTION_DAYS: "7" }), { waitUntil: (p: Promise<unknown>) => void waiting.push(p), passThroughOnException() {} } as unknown as ExecutionContext);
  await Promise.all(waiting);
  expect(await copies()).toBe(0);
});
