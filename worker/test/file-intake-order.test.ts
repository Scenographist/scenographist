/**
 * Scanning (#363), the storage limit (#580) and the withdrawal record (#548) all
 * on at once. The order in putProjectFile is: room, scan, recorded write, then
 * the private copy goes. Each is tested alone elsewhere; here is what they do to
 * each other. The scanner is a stub.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import type { Env } from "../env";
import { DELETED_DAYS } from "../../shared/schema";
import { sweepDeleted } from "../services/deletions";
import { sweepQuarantine } from "../services/quarantine-sweep";
import { TEST_ORIGIN, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

const PDF = new TextEncoder().encode("%PDF-1.4 synthetic"), TYPE = "application/pdf", ID = "synthetic-scanner-1", HOUR = 3_600_000;
const clean = { contentValid: true, clean: true, verifier: ID, detectedMediaType: TYPE };
let user: TestUser, projectId: string, id: string, steps: string[], scan: () => Promise<Response>;

/** Everything on, writing down each step that reaches storage, the scanner or the record. */
const all = (extra: Partial<Record<keyof Env, unknown>> = {}): Env => {
  const place = (key: string) => (key.startsWith("quarantine/") ? "private" : "project");
  const bucket = new Proxy(env.BUCKET, { get: (target, key) => {
    const real = target[key as keyof R2Bucket] as unknown;
    if (key !== "put" && key !== "delete") return typeof real === "function" ? real.bind(target) : real;
    return (name: string, ...rest: unknown[]) => { steps.push(`${key} ${place(String(name))}`); return (real as Function).call(target, name, ...rest); };
  } });
  const log = new Proxy(env.WITHDRAWAL_LOG, { get: (target, key) => {
    if (key !== "get") return (target[key as keyof typeof target] as Function).bind(target);
    return (object: DurableObjectId) => { const stub = target.get(object);
      return { returning: (t: never) => { steps.push("record asked"); return stub.returning(t); }, settle: (n: number) => { steps.push("record settled"); return stub.settle(n); },
        ask: (t: never) => stub.ask(t), history: () => stub.history() }; };
  } });
  const settings = { FILE_SCANNING: "required", FILE_SCANNER_ID: ID, FILE_SCANNER: { fetch: () => { steps.push("scan"); return scan(); } },
    WITHDRAWAL_RECORD: "on", ACCOUNT_STORAGE_LIMIT_BYTES: "1000", BUCKET: bucket, WITHDRAWAL_LOG: log, ...extra };
  return Object.create(env, Object.fromEntries(Object.entries(settings).map(([k, value]) => [k, { value, enumerable: true }])));
};
const upload = async (as = all()) => (await app.fetch(new Request(`${TEST_ORIGIN}/api/projects/${projectId}/files`, { method: "POST", body: PDF,
  headers: { Cookie: user.cookie, "Content-Type": TYPE, "X-Filename": "a.pdf", "Content-Length": String(PDF.byteLength) } }), as)).status;
const remove = async () => (await app.fetch(new Request(`${TEST_ORIGIN}/api/projects/${projectId}/files/${id}`, { method: "DELETE",
  headers: { Cookie: user.cookie, Origin: TEST_ORIGIN } }), all())).status;
const history = async () => (await env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(user.id)).history()).entries.map((e) => `${e.change}${e.settledAt ? "" : " unconfirmed"}`);
const stored = async (prefix: string) => (await env.BUCKET.list({ prefix })).objects.length;
const forgetVerdict = () => env.DB.prepare("DELETE FROM project_media_versions").run();

beforeEach(async () => {
  await resetDatabase();
  for (const o of (await env.BUCKET.list()).objects) await env.BUCKET.delete(o.key);
  user = await registerUser("order@example.com");
  projectId = ((await (await requestAs(user, "/api/projects", json("POST", { title: "A", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
  id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", PDF))].map((b) => b.toString(16).padStart(2, "0")).join("");
  scan = async () => Response.json(clean);
  // Uploaded and deleted once, so sending it again is a return that must be recorded.
  steps = [];
  expect([await upload(), await remove(), await history()]).toEqual([201, 204, ["withdrawn"]]);
  steps = [];
});
afterEach(() => vi.restoreAllMocks());

it("scans, then records around the write, then removes the private copy", async () => {
  await forgetVerdict();
  expect(await upload()).toBe(201);
  expect(steps).toEqual(["put private", "scan", "record asked", "put project", "record settled", "delete private"]);
  expect([await history(), await stored("quarantine/"), await stored("users/")]).toEqual([["withdrawn", "returned"], 0, 1]);
});

it("a file without room is neither kept, scanned nor recorded as returned", async () => {
  await forgetVerdict();
  expect(await upload(all({ ACCOUNT_STORAGE_LIMIT_BYTES: "5" }))).toBe(413);
  expect([steps, await history()]).toEqual([[], ["withdrawn"]]);
});

it.each([
  ["refused", async () => Response.json({ ...clean, clean: false }), 422],
  ["not checked because the scanner is down", async () => { throw new Error("synthetic outage"); }, 503],
] as const)("a file that is %s is never recorded as returned", async (_name, answer, status) => {
  await forgetVerdict();
  scan = answer;
  for (let i = 0; i < 2; i++) expect(await upload()).toBe(status);
  expect(steps.some((s) => s.startsWith("record") || s === "put project")).toBe(false);
  expect([await history(), await stored("users/")]).toEqual([["withdrawn"], 0]);
});

it("an unreachable record stops a clean file before it is stored, and the next try finishes without another scan", async () => {
  await forgetVerdict();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const down = { idFromName: (name: string) => env.WITHDRAWAL_LOG.idFromName(name), get: () => { throw new Error("unavailable"); } };
  expect(await upload(all({ WITHDRAWAL_LOG: down }))).toBe(503);
  expect([await stored("users/"), await stored("quarantine/"), await history()]).toEqual([0, 1, ["withdrawn"]]);
  steps = [];
  expect(await upload()).toBe(201);
  expect(steps).toEqual(["record asked", "put project", "record settled", "delete private"]);
  expect([await stored("quarantine/"), await history()]).toEqual([0, ["withdrawn", "returned"]]);
});

it("the same file sent several times at once is scanned once, stored once and recorded once", async () => {
  await forgetVerdict();
  let open!: () => void;
  const started = new Promise<void>((done) => { scan = async () => { done(); await new Promise<void>((r) => { open = r; }); return Response.json(clean); }; });
  const first = upload();
  await started;
  // While the first is being scanned the others are told to come back. None gets around the scan.
  expect(await Promise.all([upload(), upload()])).toEqual([503, 503]);
  expect(await stored("users/")).toBe(0);
  // A sweep in the middle leaves the copy that is being scanned.
  expect(await sweepQuarantine(env, Date.now() + HOUR / 2)).toMatchObject({ removed: 0 });
  open();
  expect(await first).toBe(201);
  expect(await upload()).toBe(200);
  expect(steps.filter((s) => s === "scan" || s === "put project" || s === "record settled")).toEqual(["scan", "put project", "record settled"]);
  expect([await history(), await stored("users/")]).toEqual([["withdrawn", "returned"], 1]);
});

describe("a project deleted while its file is being scanned", () => {
  const hide = async () => {
    const res = await app.fetch(new Request(`${TEST_ORIGIN}/api/projects/${projectId}`, { method: "DELETE", headers: { Cookie: user.cookie, Origin: TEST_ORIGIN } }), all());
    expect(res.status).toBe(204);
  };
  const removeForGood = async () =>
    expect(await sweepDeleted({ ...env, ...all() }, Date.now() + (DELETED_DAYS + 1) * 86_400_000)).toEqual({ deleted: 1, failed: 0 });

  it("for good: gets no file, no record of a return, and leaves no private copy", async () => {
    await forgetVerdict();
    scan = async () => { await hide(); await removeForGood(); return Response.json(clean); };
    expect(await upload()).toBeGreaterThanOrEqual(400);
    expect([await stored("users/"), await stored("quarantine/")]).toEqual([0, 0]);
    expect(await history()).toEqual(["withdrawn", "withdrawn"]);
  });

  it("but still restorable: keeps the file unreadable, and loses it with the project", async () => {
    await forgetVerdict();
    scan = async () => { await hide(); return Response.json(clean); };
    expect(await upload()).toBe(201);
    expect([await stored("users/"), await stored("quarantine/")]).toEqual([1, 0]);
    expect((await requestAs(user, `/api/projects/${projectId}/files`)).status).toBe(404);
    await removeForGood();
    expect([await stored("users/"), await stored("quarantine/")]).toEqual([0, 0]);
    expect(await history()).toEqual(["withdrawn", "returned", "withdrawn"]);
  });
});

it("another account's upload to this project stops before anything is kept, scanned or recorded", async () => {
  await forgetVerdict();
  const owner = user, stranger = await registerUser("order-other@example.com");
  user = stranger;
  expect(await upload()).toBe(404);
  // The same bytes in the stranger's own project are their own file, with their own scan.
  const ownProject = projectId;
  projectId = ((await (await requestAs(stranger, "/api/projects", json("POST", { title: "B", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
  expect(steps).toEqual([]);
  expect(await upload()).toBe(201);
  expect(steps.filter((s) => s === "scan")).toHaveLength(1);
  expect(await stored(`users/${owner.id}/`)).toBe(0);
  user = owner; projectId = ownProject;
  expect(await history()).toEqual(["withdrawn"]);
});

it("a clean file whose storage write fails is not shown, keeps its private copy, and finishes on the next try", async () => {
  await forgetVerdict();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const real = env.BUCKET;
  const failing = new Proxy(real, { get: (target, key) => {
    const value = target[key as keyof R2Bucket] as unknown;
    if (key === "put") return (name: string, ...rest: unknown[]) => {
      if (String(name).startsWith("users/")) throw new Error("synthetic storage failure");
      return (value as Function).call(target, name, ...rest);
    };
    return typeof value === "function" ? value.bind(target) : value;
  } });
  expect(await upload(all({ BUCKET: failing }))).toBeGreaterThanOrEqual(500);
  expect([await stored("users/"), await stored("quarantine/")]).toEqual([0, 1]);
  expect((await (await requestAs(user, `/api/projects/${projectId}/files`)).json() as { files?: unknown[] }).files ?? []).toEqual([]);
  steps = [];
  expect(await upload()).toBe(201);
  expect(steps.includes("scan")).toBe(false);
  expect([await stored("users/"), await stored("quarantine/")]).toEqual([1, 0]);
});
